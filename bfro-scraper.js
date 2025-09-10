const axios = require('axios');
const cheerio = require('cheerio');
const fs = require('fs').promises;
const path = require('path');

class BFROScraper {
    constructor(options = {}) {
        // Core scraping configuration
        this.baseUrl = 'https://www.bfro.net';
        this.delay = options.delay || 2000;
        this.maxConcurrent = options.maxConcurrent || 3;
        this.retryAttempts = options.retryAttempts || 3;
        
        // HTTP client setup
        this.client = axios.create({
            timeout: 30000,
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
            }
        });
        
        // Request queue management
        this.requestQueue = [];
        this.activeRequests = 0;
        this.lastRequestTime = 0;
        
        // Simplified data structure
        this.dataDir = options.dataDir || './bfro_data';
        this.logsDir = path.join(this.dataDir, 'logs');
        this.cacheDir = path.join(this.dataDir, 'cache');
        this.trackingFile = path.join(this.dataDir, 'scrape_tracking.json');
        this.sightingsFile = path.join(this.dataDir, 'bfro_sightings.json');
        this.currentLogFile = null;
        this.logLevel = options.logLevel || 'INFO';
        
        // Tracking state
        this.tracking = {
            lastFullScrape: null,
            lastIncrementalScrape: null,
            scrapedReports: new Set(),
            stateLastUpdated: {},
            totalSightings: 0,
            scrapeHistory: [],
            lastGeocoded: null,
            geocodingStats: {
                totalProcessed: 0,
                successful: 0,
                failed: 0,
                lastService: null
            }
        };
    }

    // ============================================================================
    // CORE SCRAPING FUNCTIONALITY
    // ============================================================================

    async makeRequest(url, retries = 0) {
        return new Promise((resolve, reject) => {
            this.requestQueue.push(async () => {
                try {
                    const now = Date.now();
                    const timeSinceLastRequest = now - this.lastRequestTime;
                    if (timeSinceLastRequest < this.delay) {
                        await this.sleep(this.delay - timeSinceLastRequest);
                    }
                    
                    this.lastRequestTime = Date.now();
                    this.activeRequests++;
                    
                    console.log(`Fetching: ${url}`);
                    const response = await this.client.get(url);
                    
                    this.activeRequests--;
                    this.processQueue();
                    
                    resolve(response.data);
                } catch (error) {
                    this.activeRequests--;
                    this.processQueue();
                    
                    if (retries < this.retryAttempts) {
                        console.log(`Retrying ${url} (attempt ${retries + 1}/${this.retryAttempts})`);
                        setTimeout(() => {
                            this.makeRequest(url, retries + 1).then(resolve).catch(reject);
                        }, 2000 * (retries + 1));
                    } else {
                        console.error(`Failed to fetch ${url}:`, error.message);
                        reject(error);
                    }
                }
            });
            
            this.processQueue();
        });
    }

    processQueue() {
        if (this.activeRequests < this.maxConcurrent && this.requestQueue.length > 0) {
            const nextRequest = this.requestQueue.shift();
            nextRequest();
        }
    }

    sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    extractTextFromHTML(html) {
        const $ = cheerio.load(html);
        
        // BFRO uses complex table layouts, so we need to be smarter about text extraction
        const tableCellText = $('td').map((i, el) => $(el).text().trim()).get().join(' ');
        const allText = $.text();
        const bodyText = $('body').text();
        
        // Choose the best extraction - the one with the most content that contains our key patterns
        const candidates = [tableCellText, allText, bodyText].filter(text => text.length > 100);
        
        // Find the text that contains the most BFRO-specific patterns
        const textWithMostPatterns = candidates.reduce((best, current) => {
            const patterns = ['YEAR:', 'OBSERVED:', 'ENVIRONMENT:', 'Report #', 'Class'];
            const currentScore = patterns.filter(pattern => current.includes(pattern)).length;
            const bestScore = patterns.filter(pattern => best.includes(pattern)).length;
            
            return currentScore > bestScore ? current : best;
        }, candidates[0] || '');
        
        // Clean up the extracted text
        return textWithMostPatterns
            .replace(/\s+/g, ' ')  // Normalize whitespace
            .replace(/\|\s*\|/g, '') // Remove table artifacts
            .trim();
    }

    async getReportDetails(reportId) {
        try {
            const url = `${this.baseUrl}/GDB/show_report.asp?id=${reportId}`;
            const html = await this.makeRequest(url);
            const $ = cheerio.load(html);
            
            const report = {
                id: reportId,
                url: url
            };

            // Extract title
            const title = $('title').text().trim();
            if (title) {
                report.title = title;
            }

            const textContent = this.extractTextFromHTML(html);
            
            console.log(`Report ${reportId}: Extracted ${textContent.length} characters of text`);
            
            // Debug: Show first 200 chars to verify extraction worked
            if (textContent.length > 0) {
                console.log(`First 200 chars: "${textContent.substring(0, 200)}..."`);
            }

            // Comprehensive extraction patterns
            const patterns = {
                reportNumber: /Report #\s*(\d+)/i,
                classification: /Report #\s*\d+\s*\(Class\s*([AB])\)/i,
                submissionDate: /Submitted by witness on\s*([^.]+)/i,
                reportTitle: /\(Class [AB]\)[^.]*\.\s*(.+?)(?=YEAR:|$)/i,
                
                year: /YEAR:\s*(\d{4})/i,
                season: /SEASON:\s*([^A-Z]*?)(?=DATE:|YEAR:|$)/i,
                date: /DATE:\s*([^A-Z]*?)(?=STATE:|SEASON:|$)/i,
                state: /STATE:\s*([^A-Z]*?)(?=COUNTY:|DATE:|$)/i,
                county: /COUNTY:\s*([^A-Z]*?)(?=LOCATION DETAILS:|STATE:|$)/i,
                
                locationDetails: /LOCATION DETAILS:\s*(.*?)(?=NEAREST TOWN:|$)/i,
                nearestTown: /NEAREST TOWN:\s*(.*?)(?=NEAREST ROAD:|$)/i,
                nearestRoad: /NEAREST ROAD:\s*(.*?)(?=OBSERVED:|$)/i,
                
                observed: /OBSERVED:\s*(.*?)(?=ALSO NOTICED:|OTHER WITNESSES:|OTHER STORIES:|TIME AND CONDITIONS:|ENVIRONMENT:|$)/is,
                alsoNoticed: /ALSO NOTICED:\s*(.*?)(?=OTHER WITNESSES:|OTHER STORIES:|TIME AND CONDITIONS:|ENVIRONMENT:|$)/is,
                otherWitnesses: /OTHER WITNESSES:\s*(.*?)(?=OTHER STORIES:|TIME AND CONDITIONS:|ENVIRONMENT:|$)/is,
                otherStories: /OTHER STORIES:\s*(.*?)(?=TIME AND CONDITIONS:|ENVIRONMENT:|$)/is,
                timeAndConditions: /TIME AND CONDITIONS:\s*(.*?)(?=ENVIRONMENT:|$)/is,
                environment: /ENVIRONMENT:\s*(.*?)$/is
            };

            let extractedFieldCount = 0;

            // Extract all fields and clean up the values
            for (const [field, pattern] of Object.entries(patterns)) {
                const match = textContent.match(pattern);
                if (match) {
                    let value = match[1].trim();
                    
                    // Clean up concatenated field names that got captured
                    value = value.replace(/[A-Z][A-Z\s]+:.*$/g, '').trim();
                    
                    // Only store non-empty values
                    if (value && value !== 'Unknown' && value !== 'N/A' && value !== '') {
                        report[field] = value;
                        extractedFieldCount++;
                    }
                }
            }

            // Additional cleanup for specific fields that might have artifacts
            const fieldsToClean = ['season', 'date', 'state', 'county'];
            fieldsToClean.forEach(field => {
                if (report[field]) {
                    // Remove any trailing field names that got captured
                    const cleanPatterns = [
                        /DATE:.*/i, /STATE:.*/i, /COUNTY:.*/i, 
                        /LOCATION DETAILS:.*/i, /NEAREST TOWN:.*/i
                    ];
                    
                    cleanPatterns.forEach(cleanPattern => {
                        report[field] = report[field].replace(cleanPattern, '').trim();
                    });
                    
                    // Remove if now empty
                    if (!report[field] || report[field] === 'Unknown' || report[field] === 'N/A') {
                        delete report[field];
                        extractedFieldCount--;
                    }
                }
            });

            console.log(`Report ${reportId}: Successfully extracted ${extractedFieldCount} detailed fields`);
            return report;
            
        } catch (error) {
            console.error(`Error fetching report ${reportId}:`, error.message);
            return null;
        }
    }

    async getStates() {
        try {
            const html = await this.makeRequest(`${this.baseUrl}/gdb/`);
            const $ = cheerio.load(html);
            const states = [];

            $('a[href*="state_listing.asp?state="]').each((i, element) => {
                const href = $(element).attr('href');
                const url = new URL(href, this.baseUrl);
                const stateCode = url.searchParams.get('state');
                const stateName = $(element).text().trim();
                
                if (stateCode && stateName) {
                    states.push({
                        code: stateCode,
                        name: stateName,
                        url: url.toString()
                    });
                }
            });

            console.log(`Found ${states.length} states`);
            return states;
        } catch (error) {
            console.error('Error fetching states:', error.message);
            return [];
        }
    }

    async getCounties(stateCode) {
        try {
            const url = `${this.baseUrl}/GDB/state_listing.asp?state=${stateCode}`;
            const html = await this.makeRequest(url);
            const $ = cheerio.load(html);
            const counties = [];

            $('a[href*="show_county_reports.asp"]').each((i, element) => {
                const href = $(element).attr('href');
                const urlObj = new URL(href, this.baseUrl);
                const county = urlObj.searchParams.get('county');
                const state = urlObj.searchParams.get('state');
                
                if (county && state === stateCode) {
                    counties.push({
                        name: county,
                        state: state,
                        url: urlObj.toString()
                    });
                }
            });

            console.log(`Found ${counties.length} counties for ${stateCode}`);
            return counties;
        } catch (error) {
            console.error(`Error fetching counties for ${stateCode}:`, error.message);
            return [];
        }
    }

    async getReportIds(stateCode, countyName) {
        try {
            const url = `${this.baseUrl}/GDB/show_county_reports.asp?state=${stateCode}&county=${countyName}`;
            const html = await this.makeRequest(url);
            const $ = cheerio.load(html);
            const reportIds = [];

            $('a[href*="show_report.asp?id="]').each((i, element) => {
                const href = $(element).attr('href');
                const urlObj = new URL(href, this.baseUrl);
                const reportId = urlObj.searchParams.get('id');
                
                if (reportId) {
                    reportIds.push(reportId);
                }
            });

            console.log(`Found ${reportIds.length} reports for ${countyName}, ${stateCode}`);
            return reportIds;
        } catch (error) {
            console.error(`Error fetching reports for ${countyName}, ${stateCode}:`, error.message);
            return [];
        }
    }

    // ============================================================================
    // ENHANCED FEATURES
    // ============================================================================

    async initializeDirectories() {
        await fs.mkdir(this.dataDir, { recursive: true });
        await fs.mkdir(this.logsDir, { recursive: true });
        await fs.mkdir(this.cacheDir, { recursive: true });
        await this.log('INFO', 'Directory structure initialized');
    }

    async initializeLogging(sessionType = 'unknown') {
        try {
            await fs.mkdir(this.logsDir, { recursive: true });
            
            const timestamp = new Date().toISOString().slice(0, 19).replace(/:/g, '-');
            this.currentLogFile = path.join(this.logsDir, `bfro_${sessionType}_${timestamp}.log`);
            
            await this.log('INFO', '='.repeat(60));
            await this.log('INFO', `BFRO SCRAPER SESSION START - ${sessionType.toUpperCase()}`);
            await this.log('INFO', `Session started at: ${new Date().toISOString()}`);
            await this.log('INFO', `Log level: ${this.logLevel}`);
            await this.log('INFO', `Data directory: ${this.dataDir}`);
            await this.log('INFO', '='.repeat(60));
            
        } catch (error) {
            console.error('Failed to initialize logging:', error.message);
        }
    }

    async log(level, message, data = null) {
        const timestamp = new Date().toISOString();
        const logLevels = { DEBUG: 0, INFO: 1, WARN: 2, ERROR: 3 };
        
        if (logLevels[level] < logLevels[this.logLevel]) {
            return;
        }
        
        let logEntry = `[${timestamp}] [${level.padEnd(5)}] ${message}`;
        if (data) {
            logEntry += `\n${JSON.stringify(data, null, 2)}`;
        }
        
        const colors = {
            DEBUG: '\x1b[36m',
            INFO: '\x1b[32m',
            WARN: '\x1b[33m',
            ERROR: '\x1b[31m',
            RESET: '\x1b[0m'
        };
        
        console.log(`${colors[level] || ''}${logEntry}${colors.RESET}`);
        
        if (this.currentLogFile) {
            try {
                await fs.appendFile(this.currentLogFile, logEntry + '\n', 'utf8');
            } catch (error) {
                console.error('Failed to write to log file:', error.message);
            }
        }
    }

    async logError(error, context = '') {
        await this.log('ERROR', `${context}: ${error.message}`, {
            error: error.message,
            stack: error.stack,
            context: context
        });
    }

    async finalizeLogging(sessionType, stats) {
        await this.log('INFO', '='.repeat(60));
        await this.log('INFO', `${sessionType.toUpperCase()} SESSION COMPLETED`);
        await this.log('INFO', `Session ended at: ${new Date().toISOString()}`);
        await this.log('INFO', 'FINAL STATISTICS', stats);
        await this.log('INFO', `Log saved to: ${this.currentLogFile}`);
        await this.log('INFO', '='.repeat(60));
    }

    async initializeTracking() {
        try {
            await this.initializeDirectories();
            
            try {
                const trackingData = await fs.readFile(this.trackingFile, 'utf8');
                const parsed = JSON.parse(trackingData);
                this.tracking = {
                    ...this.tracking,
                    ...parsed,
                    scrapedReports: new Set(parsed.scrapedReports || [])
                };
                await this.log('INFO', `Loaded tracking data: ${this.tracking.scrapedReports.size} known reports`);
            } catch (error) {
                await this.log('INFO', 'No existing tracking data found, starting fresh');
            }
        } catch (error) {
            await this.logError(error, 'Error initializing tracking');
        }
    }

    async saveTracking() {
        try {
            const trackingToSave = {
                ...this.tracking,
                scrapedReports: Array.from(this.tracking.scrapedReports)
            };
            await fs.writeFile(this.trackingFile, JSON.stringify(trackingToSave, null, 2), 'utf8');
            await this.log('DEBUG', 'Tracking data saved successfully');
        } catch (error) {
            await this.logError(error, 'Error saving tracking data');
        }
    }

    async loadSightingsData() {
        try {
            const sightingsData = await fs.readFile(this.sightingsFile, 'utf8');
            const sightings = JSON.parse(sightingsData);
            await this.log('INFO', `Loaded ${sightings.length} sightings from database`);
            return sightings;
        } catch (error) {
            await this.log('INFO', 'No existing sightings database found');
            return [];
        }
    }

    async saveSightingsData(sightings) {
        try {
            await fs.writeFile(this.sightingsFile, JSON.stringify(sightings, null, 2), 'utf8');
            await this.log('INFO', `Saved ${sightings.length} sightings to database`);
            
            console.log(`💾 Updated main database:`);
            console.log(`   📊 bfro_sightings.json: ${sightings.length} sightings`);
        } catch (error) {
            await this.logError(error, 'Error saving sightings database');
        }
    }

    async getNewReportsForState(stateCode) {
        await this.log('INFO', `Checking for new reports in ${stateCode.toUpperCase()}`);
        
        const counties = await this.getCounties(stateCode);
        const newReports = [];
        let totalChecked = 0;
        let newFound = 0;

        for (const county of counties) {
            try {
                const reportIds = await this.getReportIds(stateCode, county.name);
                totalChecked += reportIds.length;

                const newReportIds = reportIds.filter(id => !this.tracking.scrapedReports.has(id));
                
                if (newReportIds.length > 0) {
                    await this.log('INFO', `${county.name}: ${newReportIds.length} new reports (${reportIds.length} total)`);
                    
                    const batchSize = 5;
                    for (let i = 0; i < newReportIds.length; i += batchSize) {
                        const batch = newReportIds.slice(i, i + batchSize);
                        
                        await this.log('DEBUG', `Processing batch ${Math.floor(i/batchSize) + 1}/${Math.ceil(newReportIds.length/batchSize)} for ${county.name}`);
                        
                        const batchPromises = batch.map(async (reportId) => {
                            try {
                                const report = await this.getReportDetails(reportId);
                                if (report) {
                                    const enhancedReport = {
                                        ...report,
                                        id: reportId,
                                        stateCode: stateCode,
                                        stateName: this.getStateName(stateCode),
                                        countyName: county.name,
                                        scrapedAt: new Date().toISOString(),
                                        dataVersion: "2.0",
                                        geocoded: false
                                    };
                                    
                                    this.tracking.scrapedReports.add(reportId);
                                    await this.log('DEBUG', `Successfully scraped report ${reportId}`);
                                    return enhancedReport;
                                }
                                return null;
                            } catch (error) {
                                await this.logError(error, `Failed to scrape report ${reportId}`);
                                return null;
                            }
                        });
                        
                        const batchResults = await Promise.all(batchPromises);
                        const validReports = batchResults.filter(report => report !== null);
                        newReports.push(...validReports);
                        newFound += validReports.length;
                    }
                } else {
                    await this.log('DEBUG', `${county.name}: No new reports (${reportIds.length} already scraped)`);
                }

            } catch (error) {
                await this.logError(error, `Failed to process county ${county.name} in ${stateCode}`);
            }
        }

        await this.log('INFO', `${stateCode.toUpperCase()}: Found ${newFound} new reports (checked ${totalChecked} total)`);
        return newReports;
    }

    async performFullScrape() {
        const sessionType = 'full_scrape';
        await this.initializeLogging(sessionType);
        await this.log('INFO', 'PERFORMING FULL INITIAL SCRAPE');
        
        await this.initializeTracking();
        
        const states = await this.getStates();
        const allSightings = [];
        const timestamp = new Date().toISOString();
        const startTime = Date.now();
        
        let successfulStates = 0;
        let failedStates = 0;
        let stateResults = [];

        await this.log('INFO', `Found ${states.length} states to scrape`);

        for (let i = 0; i < states.length; i++) {
            const state = states[i];
            const stateStartTime = Date.now();
            
            await this.log('INFO', `[${i+1}/${states.length}] Starting ${state.name} (${state.code})`);
            
            try {
                const counties = await this.getCounties(state.code);
                let stateReportCount = 0;
                
                for (const county of counties) {
                    try {
                        const reportIds = await this.getReportIds(state.code, county.name);
                        
                        if (reportIds.length > 0) {
                            await this.log('DEBUG', `${county.name}: Processing ${reportIds.length} reports`);
                            
                            const batchSize = 5;
                            let countyReportCount = 0;
                            
                            for (let j = 0; j < reportIds.length; j += batchSize) {
                                const batch = reportIds.slice(j, j + batchSize);
                                
                                const batchPromises = batch.map(async (reportId) => {
                                    try {
                                        const report = await this.getReportDetails(reportId);
                                        if (report) {
                                            const enhancedReport = {
                                                ...report,
                                                id: reportId,
                                                stateCode: state.code,
                                                stateName: state.name,
                                                countyName: county.name,
                                                scrapedAt: timestamp,
                                                dataVersion: "2.0",
                                                geocoded: false
                                            };
                                            
                                            this.tracking.scrapedReports.add(reportId);
                                            return enhancedReport;
                                        }
                                        return null;
                                    } catch (error) {
                                        await this.logError(error, `Failed to scrape report ${reportId} in ${county.name}, ${state.code}`);
                                        return null;
                                    }
                                });
                                
                                const batchResults = await Promise.all(batchPromises);
                                const validReports = batchResults.filter(report => report !== null);
                                allSightings.push(...validReports);
                                countyReportCount += validReports.length;
                            }
                            
                            stateReportCount += countyReportCount;
                        }
                    } catch (error) {
                        await this.logError(error, `Failed to process county ${county.name} in ${state.code}`);
                    }
                }
                
                this.tracking.stateLastUpdated[state.code] = timestamp;
                const stateTime = (Date.now() - stateStartTime) / 1000;
                
                const stateResult = {
                    state: state.name,
                    code: state.code,
                    reportsScraped: stateReportCount,
                    timeSeconds: stateTime,
                    status: 'success'
                };
                
                stateResults.push(stateResult);
                successfulStates++;
                
                await this.log('INFO', `Completed ${state.name}: ${stateReportCount} reports in ${stateTime.toFixed(1)}s`);
                
            } catch (error) {
                failedStates++;
                const stateResult = {
                    state: state.name,
                    code: state.code,
                    reportsScraped: 0,
                    timeSeconds: (Date.now() - stateStartTime) / 1000,
                    status: 'failed',
                    error: error.message
                };
                
                stateResults.push(stateResult);
                await this.logError(error, `Failed to scrape ${state.name}`);
            }
        }

        this.tracking.lastFullScrape = timestamp;
        this.tracking.totalSightings = allSightings.length;
        this.tracking.scrapeHistory.push({
            type: 'full',
            timestamp: timestamp,
            sightingsFound: allSightings.length,
            newSightings: allSightings.length,
            duration: Date.now() - startTime,
            successfulStates: successfulStates,
            failedStates: failedStates
        });

        await this.saveSightingsData(allSightings);
        await this.saveTracking();

        const totalTime = (Date.now() - startTime) / 1000;
        const finalStats = {
            totalSightings: allSightings.length,
            totalStates: states.length,
            successfulStates: successfulStates,
            failedStates: failedStates,
            totalTimeSeconds: totalTime,
            totalTimeHours: (totalTime / 3600).toFixed(2),
            averageSightingsPerMinute: ((allSightings.length / totalTime) * 60).toFixed(2),
            stateResults: stateResults
        };

        await this.finalizeLogging(sessionType, finalStats);

        console.log(`\n🎉 FULL SCRAPE COMPLETED!`);
        console.log(`📊 Total sightings collected: ${allSightings.length}`);
        console.log(`⏱️  Total time: ${(totalTime / 3600).toFixed(2)} hours`);
        console.log(`💾 Data saved to: ${this.dataDir}`);
        console.log(`📄 Log saved to: ${this.currentLogFile}`);

        return allSightings;
    }

    async performIncrementalUpdate() {
        const sessionType = 'incremental_update';
        await this.initializeLogging(sessionType);
        await this.log('INFO', 'PERFORMING INCREMENTAL UPDATE');
        
        await this.initializeTracking();
        
        if (!this.tracking.lastFullScrape) {
            await this.log('ERROR', 'No full scrape found. Run full scrape first.');
            console.log('❌ No full scrape found. Run full scrape first.');
            return null;
        }

        const states = await this.getStates();
        const newSightings = [];
        const timestamp = new Date().toISOString();
        const startTime = Date.now();
        
        let statesWithUpdates = 0;
        let stateResults = [];
        
        await this.log('INFO', `Last full scrape: ${this.tracking.lastFullScrape}`);
        await this.log('INFO', `Last incremental: ${this.tracking.lastIncrementalScrape || 'Never'}`);
        await this.log('INFO', `Currently tracking: ${this.tracking.scrapedReports.size} reports`);

        for (let i = 0; i < states.length; i++) {
            const state = states[i];
            const stateStartTime = Date.now();
            
            await this.log('INFO', `[${i+1}/${states.length}] Checking ${state.name} for updates`);
            
            try {
                const stateNewReports = await this.getNewReportsForState(state.code);
                const stateTime = (Date.now() - stateStartTime) / 1000;
                
                const stateResult = {
                    state: state.name,
                    code: state.code,
                    newSightingsFound: stateNewReports.length,
                    timeSeconds: stateTime,
                    status: 'success'
                };
                
                if (stateNewReports.length > 0) {
                    newSightings.push(...stateNewReports);
                    this.tracking.stateLastUpdated[state.code] = timestamp;
                    statesWithUpdates++;
                    
                    await this.log('INFO', `${state.name}: Found ${stateNewReports.length} new sightings`);
                } else {
                    await this.log('DEBUG', `${state.name}: No new sightings found`);
                }
                
                stateResults.push(stateResult);
                
            } catch (error) {
                const stateResult = {
                    state: state.name,
                    code: state.code,
                    newSightingsFound: 0,
                    timeSeconds: (Date.now() - stateStartTime) / 1000,
                    status: 'failed',
                    error: error.message
                };
                
                stateResults.push(stateResult);
                await this.logError(error, `Failed to check ${state.name}`);
            }
        }

        const totalTime = (Date.now() - startTime) / 1000;

        if (newSightings.length > 0) {
            const existingSightings = await this.loadSightingsData();
            const allSightings = [...existingSightings, ...newSightings];
            
            this.tracking.lastIncrementalScrape = timestamp;
            this.tracking.totalSightings = allSightings.length;
            this.tracking.scrapeHistory.push({
                type: 'incremental',
                timestamp: timestamp,
                sightingsFound: newSightings.length,
                newSightings: newSightings.length,
                duration: Date.now() - startTime,
                statesWithUpdates: statesWithUpdates
            });

            await this.saveSightingsData(allSightings);
            await this.saveTracking();

            const updateStats = {
                newSightingsFound: newSightings.length,
                totalSightingsNow: allSightings.length,
                statesChecked: states.length,
                statesWithUpdates: statesWithUpdates,
                totalTimeSeconds: totalTime,
                totalTimeMinutes: (totalTime / 60).toFixed(2),
                stateResults: stateResults
            };

            await this.finalizeLogging(sessionType, updateStats);

            console.log(`\n🎉 INCREMENTAL UPDATE COMPLETED!`);
            console.log(`📈 New sightings found: ${newSightings.length}`);
            console.log(`📊 Total sightings now: ${allSightings.length}`);
            console.log(`⏱️  Update time: ${(totalTime / 60).toFixed(2)} minutes`);

        } else {
            this.tracking.lastIncrementalScrape = timestamp;
            this.tracking.scrapeHistory.push({
                type: 'incremental',
                timestamp: timestamp,
                sightingsFound: 0,
                newSightings: 0,
                duration: Date.now() - startTime,
                statesWithUpdates: 0
            });
            await this.saveTracking();

            console.log(`\n✅ NO NEW SIGHTINGS FOUND`);
            console.log(`📊 Database is up to date with ${this.tracking.totalSightings} sightings`);
            console.log(`⏱️  Check time: ${(totalTime / 60).toFixed(2)} minutes`);
        }

        return newSightings;
    }

    async showStatus() {
        await this.initializeLogging('status_check');
        await this.initializeTracking();
        
        console.log('\n📊 BFRO SCRAPER STATUS');
        console.log('=====================');
        console.log(`📁 Data directory: ${this.dataDir}`);
        console.log(`📅 Last full scrape: ${this.tracking.lastFullScrape || 'Never'}`);
        console.log(`📅 Last incremental: ${this.tracking.lastIncrementalScrape || 'Never'}`);
        console.log(`📅 Last geocoded: ${this.tracking.lastGeocoded || 'Never'}`);
        console.log(`📊 Total tracked reports: ${this.tracking.scrapedReports.size}`);
        console.log(`📈 Total database sightings: ${this.tracking.totalSightings}`);
        
        if (this.tracking.geocodingStats.totalProcessed > 0) {
            const rate = (this.tracking.geocodingStats.successful / this.tracking.geocodingStats.totalProcessed * 100).toFixed(1);
            console.log(`🌍 Geocoding stats: ${this.tracking.geocodingStats.successful}/${this.tracking.geocodingStats.totalProcessed} (${rate}%)`);
            console.log(`📡 Last geocoding service: ${this.tracking.geocodingStats.lastService || 'Unknown'}`);
        }
        
        if (this.tracking.scrapeHistory.length > 0) {
            console.log('\n📋 Recent scrape history:');
            this.tracking.scrapeHistory.slice(-5).forEach(entry => {
                const duration = entry.duration ? ` (${(entry.duration / 1000 / 60).toFixed(1)}min)` : '';
                console.log(`   ${entry.timestamp} - ${entry.type}: ${entry.newSightings} new sightings${duration}`);
            });
        }
        
        try {
            const files = await fs.readdir(this.dataDir);
            const logFiles = await fs.readdir(this.logsDir).catch(() => []);
            
            console.log(`\n📂 Data files (${files.length}):`);
            files.forEach(file => console.log(`   ${file}`));
            
            if (logFiles.length > 0) {
                console.log(`\n📄 Recent log files (${logFiles.length}):`);
                logFiles.slice(-5).forEach(file => console.log(`   ${file}`));
            }
            
        } catch (error) {
            console.log('   No data directory found');
            await this.logError(error, 'Error reading data directory');
        }

        await this.log('INFO', 'Status check completed');
        console.log(`\n📄 Status log saved to: ${this.currentLogFile}`);
    }

    async testScrapeAlaska() {
        await this.initializeLogging('test_alaska');
        await this.initializeTracking();
        
        console.log('\n🧪 TESTING ALASKA SCRAPE');
        console.log('========================');
        
        try {
            await this.log('INFO', 'Starting Alaska test scrape');
            
            const counties = await this.getCounties('ak');
            await this.log('INFO', `Found ${counties.length} counties in Alaska`);
            
            const allSightings = [];
            
            for (const county of counties.slice(0, 2)) {
                await this.log('INFO', `Processing county: ${county.name}`);
                
                const reportIds = await this.getReportIds('ak', county.name);
                await this.log('INFO', `Found ${reportIds.length} reports in ${county.name}`);
                
                for (const reportId of reportIds.slice(0, 3)) {
                    try {
                        const report = await this.getReportDetails(reportId);
                        if (report) {
                            const enhancedReport = {
                                ...report,
                                id: reportId,
                                stateCode: 'ak',
                                stateName: 'Alaska',
                                countyName: county.name,
                                scrapedAt: new Date().toISOString(),
                                dataVersion: "2.0",
                                geocoded: false
                            };
                            
                            allSightings.push(enhancedReport);
                            this.tracking.scrapedReports.add(reportId);
                            
                            await this.log('INFO', `Successfully scraped report ${reportId}`);
                        }
                    } catch (error) {
                        await this.logError(error, `Failed to scrape report ${reportId}`);
                    }
                }
            }
            
            if (allSightings.length > 0) {
                await this.saveSightingsData(allSightings);
                
                this.tracking.totalSightings = allSightings.length;
                this.tracking.lastFullScrape = new Date().toISOString();
                this.tracking.scrapeHistory.push({
                    type: 'test',
                    timestamp: new Date().toISOString(),
                    sightingsFound: allSightings.length,
                    newSightings: allSightings.length
                });
                
                await this.saveTracking();
            }
            
            await this.log('INFO', `Test completed: ${allSightings.length} sightings scraped`);
            console.log(`\n✅ TEST COMPLETED: ${allSightings.length} sightings from Alaska`);
            console.log(`📄 Log saved to: ${this.currentLogFile}`);
            
        } catch (error) {
            await this.logError(error, 'Test scrape failed');
            console.error('❌ Test failed:', error.message);
        }
    }

    // ============================================================================
    // UTILITY METHODS
    // ============================================================================

    getStateName(stateCode) {
        const stateNames = {
            'ak': 'Alaska', 'al': 'Alabama', 'ar': 'Arkansas', 'az': 'Arizona',
            'ca': 'California', 'co': 'Colorado', 'ct': 'Connecticut', 'de': 'Delaware',
            'fl': 'Florida', 'ga': 'Georgia', 'hi': 'Hawaii', 'ia': 'Iowa',
            'id': 'Idaho', 'il': 'Illinois', 'in': 'Indiana', 'ks': 'Kansas',
            'ky': 'Kentucky', 'la': 'Louisiana', 'ma': 'Massachusetts', 'md': 'Maryland',
            'me': 'Maine', 'mi': 'Michigan', 'mn': 'Minnesota', 'mo': 'Missouri',
            'ms': 'Mississippi', 'mt': 'Montana', 'nc': 'North Carolina', 'nd': 'North Dakota',
            'ne': 'Nebraska', 'nh': 'New Hampshire', 'nj': 'New Jersey', 'nm': 'New Mexico',
            'nv': 'Nevada', 'ny': 'New York', 'oh': 'Ohio', 'ok': 'Oklahoma',
            'or': 'Oregon', 'pa': 'Pennsylvania', 'ri': 'Rhode Island', 'sc': 'South Carolina',
            'sd': 'South Dakota', 'tn': 'Tennessee', 'tx': 'Texas', 'ut': 'Utah',
            'va': 'Virginia', 'vt': 'Vermont', 'wa': 'Washington', 'wi': 'Wisconsin',
            'wv': 'West Virginia', 'wy': 'Wyoming'
        };
        return stateNames[stateCode] || stateCode.toUpperCase();
    }

    // Legacy method for backward compatibility
    async scrapeState(stateCode, outputFormat = 'json', outputFile = null) {
        if (!outputFile) {
            outputFile = `bfro_sightings_${stateCode}`;
        }

        console.log(`Starting scrape for state: ${stateCode}`);
        const sightings = [];
        
        try {
            const counties = await this.getCounties(stateCode);
            
            for (const county of counties) {
                console.log(`Processing county: ${county.name}`);
                
                const reportIds = await this.getReportIds(stateCode, county.name);
                
                const batchSize = 5;
                for (let i = 0; i < reportIds.length; i += batchSize) {
                    const batch = reportIds.slice(i, i + batchSize);
                    
                    const batchPromises = batch.map(async (reportId) => {
                        const report = await this.getReportDetails(reportId);
                        if (report) {
                            report.stateCode = stateCode;
                            report.countyName = county.name;
                            return report;
                        }
                        return null;
                    });
                    
                    const batchResults = await Promise.all(batchPromises);
                    const validReports = batchResults.filter(report => report !== null);
                    sightings.push(...validReports);
                    
                    console.log(`Processed batch ${Math.floor(i/batchSize) + 1}/${Math.ceil(reportIds.length/batchSize)} for ${county.name}`);
                }
            }

            await this.saveReports(sightings, outputFile, outputFormat);
            console.log(`Scraping completed! Found ${sightings.length} sightings for ${stateCode}`);
            
            return sightings;
        } catch (error) {
            console.error(`Error scraping state ${stateCode}:`, error.message);
            throw error;
        }
    }

    async saveReports(sightings, filename, format) {
        const timestamp = new Date().toISOString().slice(0, 19).replace(/:/g, '-');
        const fullFilename = `${filename}_${timestamp}.${format}`;
        
        try {
            if (format.toLowerCase() === 'json') {
                await fs.writeFile(fullFilename, JSON.stringify(sightings, null, 2), 'utf8');
            } else if (format.toLowerCase() === 'csv') {
                const csvContent = this.convertToCSV(sightings);
                await fs.writeFile(fullFilename, csvContent, 'utf8');
            }
            
            console.log(`Saved ${sightings.length} sightings to ${fullFilename}`);
        } catch (error) {
            console.error(`Error saving file ${fullFilename}:`, error.message);
        }
    }

    convertToCSV(sightings) {
        if (sightings.length === 0) return '';
        
        const headers = [
            'id', 'reportNumber', 'title', 'date', 'season', 'timeOfDay',
            'locationDetails', 'nearestTown', 'nearestRoad', 'countyName',
            'stateName', 'stateCode', 'classification', 'observed',
            'alsoNoticed', 'otherWitnesses', 'otherStories', 'timeAndConditions',
            'environment', 'url', 'scrapedAt', 'dataVersion', 'geocoded'
        ];
        
        const rows = sightings.map(sighting => [
            sighting.id || '',
            sighting.reportNumber || '',
            (sighting.title || '').replace(/"/g, '""'),
            sighting.date || '',
            sighting.season || '',
            sighting.timeOfDay || '',
            (sighting.locationDetails || '').replace(/"/g, '""'),
            (sighting.nearestTown || '').replace(/"/g, '""'),
            (sighting.nearestRoad || '').replace(/"/g, '""'),
            sighting.countyName || '',
            sighting.stateName || '',
            sighting.stateCode || '',
            sighting.classification || '',
            (sighting.observed || '').replace(/"/g, '""'),
            (sighting.alsoNoticed || '').replace(/"/g, '""'),
            (sighting.otherWitnesses || '').replace(/"/g, '""'),
            (sighting.otherStories || '').replace(/"/g, '""'),
            (sighting.timeAndConditions || '').replace(/"/g, '""'),
            (sighting.environment || '').replace(/"/g, '""'),
            sighting.url || '',
            sighting.scrapedAt || '',
            sighting.dataVersion || '2.0',
            sighting.geocoded || false
        ]);
        
        return [headers, ...rows]
            .map(row => row.map(cell => `"${cell}"`).join(','))
            .join('\n');
    }
}

module.exports = BFROScraper;
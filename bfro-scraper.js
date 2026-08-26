const axios = require('axios');
const cheerio = require('cheerio');
const fs = require('fs').promises;
const path = require('path');

const { RequestQueue } = require('./lib/request-queue');
const { SightingsDatabase } = require('./lib/database');
const { parseReportHtml } = require('./lib/report-parser');

class BFROScraper {
    constructor(options = {}) {
        // Core scraping configuration
        this.baseUrl = 'https://www.bfro.net';
        // `??` not `||`: an explicit 0 must not silently become the default.
        this.delay = options.delay ?? 2000;
        this.maxConcurrent = options.maxConcurrent ?? 3;
        this.retryAttempts = options.retryAttempts ?? 3;
        
        // HTTP client setup
        this.client = axios.create({
            timeout: 30000,
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
            }
        });
        
        this.queue = new RequestQueue({
            maxConcurrent: this.maxConcurrent,
            delay: this.delay,
            retryAttempts: this.retryAttempts,
            onRetry: (error, attempt, max) =>
                console.log(`Retrying after "${error.message}" (attempt ${attempt}/${max})`)
        });

        // Simplified data structure
        this.dataDir = options.dataDir || './bfro_data';
        this.db = new SightingsDatabase(this.dataDir);
        this.logsDir = path.join(this.dataDir, 'logs');
        this.cacheDir = path.join(this.dataDir, 'cache');
        this.trackingFile = path.join(this.dataDir, 'scrape_tracking.json');
        this.sightingsFile = path.join(this.dataDir, 'bfro_sightings.json');
        this.currentLogFile = null;
        this.logLevel = options.logLevel || 'INFO';

        // Report ids that could not be fetched or parsed during this session.
        this.failedReports = [];
        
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

    async makeRequest(url) {
        return this.queue.push(async () => {
            console.log(`Fetching: ${url}`);
            const response = await this.client.get(url);
            return response.data;
        });
    }

    sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    /**
     * Fetch and parse one report.
     *
     * Throws on a fetch or parse failure so callers can record which report ids
     * were lost. Previously this returned null for both "page is not a report"
     * and "the request failed", so a network blip was indistinguishable from a
     * missing report and vanished from the run silently.
     */
    async getReportDetails(reportId) {
        const url = `${this.baseUrl}/GDB/show_report.asp?id=${reportId}`;
        const html = await this.makeRequest(url);
        const report = parseReportHtml(html, reportId);

        if (!report) {
            throw new Error(`No report content found at ${url}`);
        }

        report.url = url;
        return report;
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
        const sightings = await this.db.load();
        await this.log('INFO', `Loaded ${sightings.length} sightings from database`);
        return sightings;
    }

    /**
     * Merge scraped reports into the database.
     *
     * Scrapes always merge rather than replace. The previous implementation
     * wrote whatever array it was handed straight over the database, so a
     * partial run — or the Alaska-only `test` command — replaced the entire
     * dataset with its own handful of reports.
     */
    async saveSightingsData(sightings, options = {}) {
        const result = await this.db.merge(sightings, {
            overwrite: options.overwrite === true,
            reason: options.reason || 'scrape'
        });

        await this.log(
            'INFO',
            `Database now holds ${result.total} sightings ` +
            `(+${result.added} new, ${result.updated} updated)`
        );

        console.log(`💾 Database: ${result.total} sightings (+${result.added} new)`);
        if (result.backupPath) {
            console.log(`   backup: ${path.basename(result.backupPath)}`);
        }

        return result;
    }

    /**
     * Write the ids this session could not fetch, so the losses are visible and
     * can be retried rather than disappearing into the log.
     */
    async saveFailedReports(sessionType) {
        if (this.failedReports.length === 0) return null;

        const stamp = new Date().toISOString().slice(0, 19).replace(/:/g, '-');
        const file = path.join(this.logsDir, `failed_reports_${sessionType}_${stamp}.json`);

        await fs.mkdir(this.logsDir, { recursive: true });
        await fs.writeFile(file, JSON.stringify(this.failedReports, null, 2));

        console.log(`⚠️  ${this.failedReports.length} failed reports written to ${path.basename(file)}`);
        return file;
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

                    const settled = await Promise.allSettled(
                        newReportIds.map(reportId => this.getReportDetails(reportId))
                    );

                    for (let i = 0; i < settled.length; i++) {
                        const reportId = newReportIds[i];
                        const outcome = settled[i];

                        if (outcome.status === 'rejected') {
                            this.failedReports.push({
                                id: reportId,
                                state: stateCode,
                                county: county.name,
                                error: outcome.reason.message
                            });
                            await this.logError(outcome.reason, `Failed to scrape report ${reportId}`);
                            continue;
                        }

                        newReports.push({
                            ...outcome.value,
                            id: reportId,
                            stateCode: stateCode,
                            stateName: this.getStateName(stateCode),
                            countyName: county.name,
                            scrapedAt: new Date().toISOString(),
                            dataVersion: '2.0',
                            geocoded: false
                        });
                        this.tracking.scrapedReports.add(reportId);
                        newFound++;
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

                            // No manual batching: the request queue owns concurrency,
                            // so handing it every id at once still respects
                            // maxConcurrent and the inter-request delay.
                            const settled = await Promise.allSettled(
                                reportIds.map(reportId => this.getReportDetails(reportId))
                            );

                            let countyReportCount = 0;

                            for (let k = 0; k < settled.length; k++) {
                                const reportId = reportIds[k];
                                const outcome = settled[k];

                                if (outcome.status === 'rejected') {
                                    // Recorded rather than silently dropped, so a run
                                    // can be audited and the losses re-fetched.
                                    this.failedReports.push({
                                        id: reportId,
                                        state: state.code,
                                        county: county.name,
                                        error: outcome.reason.message
                                    });
                                    await this.logError(
                                        outcome.reason,
                                        `Failed to scrape report ${reportId} in ${county.name}, ${state.code}`
                                    );
                                    continue;
                                }

                                allSightings.push({
                                    ...outcome.value,
                                    id: reportId,
                                    stateCode: state.code,
                                    stateName: state.name,
                                    countyName: county.name,
                                    scrapedAt: timestamp,
                                    dataVersion: '2.0',
                                    geocoded: false
                                });
                                this.tracking.scrapedReports.add(reportId);
                                countyReportCount++;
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

                // Checkpoint after each state. A full scrape runs for hours; the
                // previous version held everything in memory and saved once at
                // the very end, so any crash discarded the entire run.
                if (allSightings.length > 0) {
                    // overwrite: a full scrape is an authoritative refresh, so
                    // existing reports are re-read from source. Geocoding is
                    // preserved by merge().
                    await this.saveSightingsData(allSightings, {
                        reason: 'checkpoint',
                        overwrite: true
                    });
                    await this.saveTracking();
                    allSightings.length = 0;
                }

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

        // Anything left over from a state that failed part-way through.
        if (allSightings.length > 0) {
            await this.saveSightingsData(allSightings, {
                reason: 'checkpoint',
                overwrite: true
            });
        }

        const totalScraped = stateResults.reduce((sum, r) => sum + r.reportsScraped, 0);
        const totalInDatabase = await this.db.count();

        this.tracking.lastFullScrape = timestamp;
        this.tracking.totalSightings = totalInDatabase;
        this.tracking.scrapeHistory.push({
            type: 'full',
            timestamp: timestamp,
            sightingsFound: totalScraped,
            newSightings: totalScraped,
            failedReports: this.failedReports.length,
            duration: Date.now() - startTime,
            successfulStates: successfulStates,
            failedStates: failedStates
        });

        await this.saveTracking();
        await this.saveFailedReports(sessionType);

        const totalTime = (Date.now() - startTime) / 1000;
        const finalStats = {
            totalSightings: totalInDatabase,
            reportsScraped: totalScraped,
            failedReports: this.failedReports.length,
            totalStates: states.length,
            successfulStates: successfulStates,
            failedStates: failedStates,
            totalTimeSeconds: totalTime,
            totalTimeHours: (totalTime / 3600).toFixed(2),
            averageSightingsPerMinute: ((totalScraped / totalTime) * 60).toFixed(2),
            stateResults: stateResults
        };

        await this.finalizeLogging(sessionType, finalStats);

        console.log(`\n🎉 FULL SCRAPE COMPLETED!`);
        console.log(`📊 Reports scraped: ${totalScraped}`);
        console.log(`📊 Database total: ${totalInDatabase}`);
        if (this.failedReports.length > 0) {
            console.log(`⚠️  Reports that could not be fetched: ${this.failedReports.length}`);
        }
        console.log(`⏱️  Total time: ${(totalTime / 3600).toFixed(2)} hours`);
        console.log(`📄 Log saved to: ${this.currentLogFile}`);

        return { scraped: totalScraped, total: totalInDatabase, failed: this.failedReports };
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
            // merge() keys on report id, so a lost tracking file cannot produce
            // duplicates the way blind concatenation did.
            const merged = await this.saveSightingsData(newSightings, { reason: 'incremental' });

            this.tracking.lastIncrementalScrape = timestamp;
            this.tracking.totalSightings = merged.total;
            this.tracking.scrapeHistory.push({
                type: 'incremental',
                timestamp: timestamp,
                sightingsFound: newSightings.length,
                newSightings: merged.added,
                failedReports: this.failedReports.length,
                duration: Date.now() - startTime,
                statesWithUpdates: statesWithUpdates
            });

            await this.saveTracking();
            await this.saveFailedReports(sessionType);

            const updateStats = {
                newSightingsFound: merged.added,
                totalSightingsNow: merged.total,
                statesChecked: states.length,
                statesWithUpdates: statesWithUpdates,
                totalTimeSeconds: totalTime,
                totalTimeMinutes: (totalTime / 60).toFixed(2),
                stateResults: stateResults
            };

            await this.finalizeLogging(sessionType, updateStats);

            console.log(`\n🎉 INCREMENTAL UPDATE COMPLETED!`);
            console.log(`📈 New sightings added: ${merged.added}`);
            console.log(`📊 Total sightings now: ${merged.total}`);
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

        // Counted from the database rather than read out of tracking, which can
        // be missing or stale while the database itself is intact.
        const actualCount = await this.db.count();
        console.log(`📈 Total database sightings: ${actualCount}`);

        if (actualCount > 0 && this.tracking.scrapedReports.size === 0) {
            console.log('   ⚠️  Tracking file is missing or empty. An incremental');
            console.log('      update would re-check every report; the merge keys');
            console.log('      on report id, so this cannot create duplicates.');
        }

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

    /**
     * Scrape a handful of Alaska reports to verify the pipeline end to end.
     *
     * Read-only against the database by default. The previous version wrote its
     * ~6 reports straight over bfro_sightings.json and stamped lastFullScrape,
     * so the documented "safe first command" destroyed an existing dataset.
     *
     * @param {object}  options
     * @param {boolean} options.persist  merge the scraped reports into the database
     */
    async testScrapeAlaska(options = {}) {
        await this.initializeLogging('test_alaska');
        await this.initializeTracking();

        console.log('\n🧪 TESTING ALASKA SCRAPE');
        console.log('========================');
        if (!options.persist) {
            console.log('(dry run — the database is not modified; pass --persist to save)');
        }

        try {
            await this.log('INFO', 'Starting Alaska test scrape');

            const counties = await this.getCounties('ak');
            await this.log('INFO', `Found ${counties.length} counties in Alaska`);

            const sightings = [];

            for (const county of counties.slice(0, 2)) {
                await this.log('INFO', `Processing county: ${county.name}`);

                const reportIds = await this.getReportIds('ak', county.name);
                await this.log('INFO', `Found ${reportIds.length} reports in ${county.name}`);

                for (const reportId of reportIds.slice(0, 3)) {
                    try {
                        const report = await this.getReportDetails(reportId);
                        sightings.push({
                            ...report,
                            id: reportId,
                            stateCode: 'ak',
                            stateName: 'Alaska',
                            countyName: county.name,
                            scrapedAt: new Date().toISOString(),
                            dataVersion: '2.0',
                            geocoded: false
                        });
                        await this.log('INFO', `Successfully scraped report ${reportId}`);
                    } catch (error) {
                        this.failedReports.push({
                            id: reportId,
                            state: 'ak',
                            county: county.name,
                            error: error.message
                        });
                        await this.logError(error, `Failed to scrape report ${reportId}`);
                    }
                }
            }

            this.#printTestSummary(sightings);

            if (options.persist && sightings.length > 0) {
                sightings.forEach(s => this.tracking.scrapedReports.add(s.id));
                const result = await this.saveSightingsData(sightings, { reason: 'test' });
                this.tracking.totalSightings = result.total;
                this.tracking.scrapeHistory.push({
                    type: 'test',
                    timestamp: new Date().toISOString(),
                    sightingsFound: sightings.length,
                    newSightings: result.added
                });
                await this.saveTracking();
            }

            await this.log('INFO', `Test completed: ${sightings.length} sightings scraped`);
            console.log(`\n✅ TEST COMPLETED: ${sightings.length} reports scraped, ` +
                `${this.failedReports.length} failed`);
            console.log(`📄 Log saved to: ${this.currentLogFile}`);

            return sightings;
        } catch (error) {
            await this.logError(error, 'Test scrape failed');
            console.error('❌ Test failed:', error.message);
            throw error;
        }
    }

    // Shows what was actually parsed, so a silent extraction regression is
    // visible from the test command rather than only after a full scrape.
    #printTestSummary(sightings) {
        if (sightings.length === 0) {
            console.log('\n⚠️  No reports were scraped.');
            return;
        }

        const interesting = [
            'reportNumber', 'classification', 'year', 'season', 'month',
            'county', 'locationDetails', 'nearestTown', 'observed'
        ];

        console.log('\n📋 FIELD COVERAGE:');
        for (const field of interesting) {
            const present = sightings.filter(s => s[field]).length;
            const flag = present === 0 ? '❌' : present === sightings.length ? '✅' : '⚠️ ';
            console.log(`   ${flag} ${field.padEnd(18)} ${present}/${sightings.length}`);
        }

        const sample = sightings[0];
        console.log(`\n📄 Sample (report ${sample.id}):`);
        console.log(`   ${sample.reportTitle || '(no title)'}`);
        console.log(`   ${sample.classification || '?'} · ${sample.year || '?'} · ${sample.season || '?'}`);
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

}

module.exports = BFROScraper;
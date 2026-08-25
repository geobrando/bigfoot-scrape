// Load environment variables from .env file
try {
    require('dotenv').config();
} catch (error) {
    // dotenv is optional, continue without it
}

const BFROScraper = require('./bfro-scraper');
let BFROGeocoder;
try {
    BFROGeocoder = require('./bfro-geocoder');
} catch (error) {
    console.error('Failed to load BFROGeocoder:', error.message);
    process.exit(1);
}
const BFRODataManager = require('./bfro-data-manager');
const fs = require('fs').promises;
const path = require('path');

const {
    isGeocoded,
    hasAnyGeocodingData,
    clearGeocodingFields
} = require('./lib/geocoding-fields');
const { SightingsDatabase } = require('./lib/database');

class BFROManager {
    constructor(options = {}) {
        this.dataDir = options.dataDir || './bfro_data';
        this.scraper = new BFROScraper({
            delay: options.delay || 2000,
            maxConcurrent: options.maxConcurrent || 3,
            retryAttempts: options.retryAttempts || 3,
            dataDir: this.dataDir,
            logLevel: options.logLevel || 'INFO'
        });
        this.dataManager = new BFRODataManager(this.dataDir);
    }

    async showGeocodingStatus() {
        try {
            const trackingFile = path.join(this.dataDir, 'scrape_tracking.json');
            const trackingData = await fs.readFile(trackingFile, 'utf8');
            const tracking = JSON.parse(trackingData);
            
            console.log('\n🌍 GEOCODING STATUS');
            console.log('==================');
            console.log(`📊 Total reports in database: ${tracking.totalSightings || tracking.totalReports || 0}`);
            console.log(`📅 Last scrape: ${tracking.lastFullScrape || tracking.lastIncrementalScrape || 'Never'}`);
            console.log(`📅 Last geocoded: ${tracking.lastGeocoded || 'Never'}`);
            
            if (tracking.geocodingStats && tracking.geocodingStats.totalProcessed > 0) {
                const stats = tracking.geocodingStats;
                const rate = (stats.successful / stats.totalProcessed * 100).toFixed(1);
                console.log(`🎯 Geocoding success rate: ${stats.successful}/${stats.totalProcessed} (${rate}%)`);
                console.log(`📡 Last service used: ${stats.lastService || 'Unknown'}`);
            } else {
                console.log(`🎯 Geocoding status: Not yet geocoded`);
            }
            
            // Check for output files
            const csvFile = path.join(this.dataDir, 'bfro_sightings.csv');
            const geojsonFile = path.join(this.dataDir, 'bfro_sightings.geojson');
            
            try {
                await fs.access(csvFile);
                console.log(`📊 CSV file: Available`);
            } catch (e) {
                console.log(`📊 CSV file: Not generated yet`);
            }
            
            try {
                await fs.access(geojsonFile);
                console.log(`🗺️ GeoJSON file: Available`);
            } catch (e) {
                console.log(`🗺️ GeoJSON file: Not generated yet`);
            }
            
        } catch (error) {
            console.log('📊 No tracking data available yet');
        }
    }

    async analyzeGeocodingServices() {
        try {
            const sightingsFile = path.join(this.dataDir, 'bfro_sightings.json');
            const data = await fs.readFile(sightingsFile, 'utf8');
            const reports = JSON.parse(data);
            
            const serviceStats = {};
            const confidenceStats = {};
            let geocoded = 0;
            let notGeocoded = 0;
            
            reports.forEach(report => {
                if (report.latitude && report.longitude) {
                    geocoded++;
                    const service = report.service || 'unknown';
                    serviceStats[service] = (serviceStats[service] || 0) + 1;
                    
                    const confidence = report.confidence || 0;
                    const bucket = confidence > 0.7 ? 'high' : confidence > 0.4 ? 'medium' : 'low';
                    confidenceStats[bucket] = (confidenceStats[bucket] || 0) + 1;
                } else {
                    notGeocoded++;
                }
            });
            
            console.log('\n📊 CURRENT GEOCODING ANALYSIS');
            console.log('=============================');
            console.log(`Total reports: ${reports.length}`);
            console.log(`Geocoded: ${geocoded}`);
            console.log(`Not geocoded: ${notGeocoded}`);
            
            console.log('\n🔧 Services used:');
            Object.entries(serviceStats).forEach(([service, count]) => {
                const percentage = (count / geocoded * 100).toFixed(1);
                console.log(`   ${service}: ${count} (${percentage}%)`);
            });
            
            console.log('\n📈 Confidence distribution:');
            Object.entries(confidenceStats).forEach(([level, count]) => {
                const percentage = (count / geocoded * 100).toFixed(1);
                console.log(`   ${level}: ${count} (${percentage}%)`);
            });
            
            // Show expensive vs cheap breakdown
            const expensiveServices = ['google'];
            const expensiveCount = Object.entries(serviceStats)
                .filter(([service, count]) => expensiveServices.includes(service))
                .reduce((sum, [service, count]) => sum + count, 0);
                
            console.log('\n💰 Cost breakdown:');
            console.log(`   Expensive services (Google): ${expensiveCount} (${(expensiveCount/geocoded*100).toFixed(1)}%)`);
            console.log(`   Budget services (OpenCage/Nominatim): ${geocoded - expensiveCount} (${((geocoded-expensiveCount)/geocoded*100).toFixed(1)}%)`);
            
            if (expensiveCount > 0) {
                console.log(`\n💡 Potential savings by re-geocoding ${expensiveCount} Google results with OpenCage:`);
                console.log(`   Current estimated cost: $${(expensiveCount * 5 / 1000).toFixed(2)}`);
                console.log(`   OpenCage cost: $${(expensiveCount * 1 / 1000).toFixed(2)}`);
                console.log(`   Savings: $${(expensiveCount * 4 / 1000).toFixed(2)}`);
            }
            
        } catch (error) {
            console.log('❌ Could not analyze services:', error.message);
        }
    }

    async geocodeReports(options = {}) {
        console.log('\n🌍 STARTING GEOCODING PROCESS');
        console.log('=============================');
        
        try {
            await this.dataManager.initializeDirectories();
            
            const sightingsFile = path.join(this.dataDir, 'bfro_sightings.json');
            const data = await fs.readFile(sightingsFile, 'utf8');
            let reports = JSON.parse(data);
            
            console.log(`📊 Loaded ${reports.length} reports for geocoding`);
            
            // If force-regeocode is enabled, clear existing geocoding data
            if (options.forceRegeocode) {
                const servicesToClear = options.clearServices || ['google', 'nominatim'];
                let clearedCount = 0;
                
                reports = reports.map(report => {
                    const shouldClear = options.clearAll || 
                        (report.service && servicesToClear.includes(report.service)) ||
                        (options.clearLowConfidence && report.confidence < 0.4);
                    
                    if (shouldClear) {
                        clearedCount++;
                        return clearGeocodingFields(report);
                    }
                    return report;
                });
                
                console.log(`🔄 Cleared geocoding data from ${clearedCount} reports`);
                if (options.clearServices && !options.clearAll) {
                    console.log(`   Services cleared: ${options.clearServices.join(', ')}`);
                }
                if (options.clearAll) {
                    console.log(`   Cleared: ALL existing geocoding data`);
                }
                if (options.clearLowConfidence) {
                    console.log(`   Cleared: Low confidence results (< 0.4)`);
                }
            }
            
            const alreadyGeocoded = reports.filter(isGeocoded).length;
            const needGeocoding = reports.length - alreadyGeocoded;
            
            console.log(`✅ Already geocoded: ${alreadyGeocoded}`);
            console.log(`🔍 Need geocoding: ${needGeocoding}`);
            
            if (needGeocoding === 0) {
                console.log('\n🎉 All reports are already geocoded!');
                console.log('Run "node bfro-manager.js process" to generate analysis files.');
                return;
            }
            
            // Initialize geocoder with environment variables
            const geocoderOptions = {
                service: options.service || 'opencage',
                fallbackServices: options.fallbackServices || ['nominatim'],
                googleApiKey: options.googleApiKey || options.apiKey || process.env.GOOGLE_GEOCODING_API_KEY,
                opencageApiKey: options.opencageApiKey || process.env.OPENCAGE_API_KEY,
                delay: options.delay || 1000,
                maxRetries: options.maxRetries || 3,
                cacheFile: path.join(this.dataDir, 'cache', 'geocoding_cache.json'),
                useFallback: options.noFallback !== true
            };
            
            // Report which services are configured without echoing key material.
            const configured = ['opencage', 'google']
                .filter(svc => geocoderOptions[`${svc}ApiKey`]);
            console.log(
                configured.length > 0
                    ? `🔑 API keys configured for: ${configured.join(', ')}`
                    : '🔑 No API keys configured — only Nominatim is available'
            );

            const geocoder = new BFROGeocoder(geocoderOptions);
            
            console.log(`🎯 Primary service: ${geocoder.primaryService || 'Unknown'}`);
            if (geocoder.useFallback && geocoder.fallbackServices && geocoder.fallbackServices.length > 0) {
                console.log(`🔄 Fallback services: ${geocoder.fallbackServices.join(', ')}`);
            }
            console.log(`⏱️ Rate limit: ${geocoder.delay || 'Unknown'}ms between requests`);
            
            if (options.testMode) {
                console.log('\n🧪 TEST MODE: Processing only 10 reports');
                const testReports = reports.slice(0, 10);
                const result = await geocoder.geocodeReports(testReports);
                console.log('\n📊 Test results:', result.stats);
                return result;
            }
            
            if (!options.force && needGeocoding > 100) {
                const estimatedMinutes = Math.ceil(needGeocoding * (geocoder.delay || 1000) / 1000 / 60);
                console.log(`\n⚠️ About to geocode ${needGeocoding} reports.`);
                console.log(`   Estimated time: ${estimatedMinutes} minutes`);
                console.log(`   With paid APIs, this may cost money!`);
                console.log(`   Continue? Add --force to skip this check`);
                console.log(`   Or run: node bfro-manager.js geocode --test`);
                return;
            }
            
            const result = await geocoder.geocodeReports(reports);
            
            const timestamp = new Date().toISOString();
            const backupFile = path.join(this.dataDir, `bfro_sightings_backup_${timestamp.slice(0, 19).replace(/:/g, '-')}.json`);
            await fs.copyFile(sightingsFile, backupFile);
            console.log(`💾 Backup created: ${path.basename(backupFile)}`);
            
            await fs.writeFile(sightingsFile, JSON.stringify(result.reports, null, 2));
            console.log(`💾 Updated bfro_sightings.json with geocoding results`);
            
            const trackingFile = path.join(this.dataDir, 'scrape_tracking.json');
            try {
                const trackingData = await fs.readFile(trackingFile, 'utf8');
                const tracking = JSON.parse(trackingData);
                
                tracking.lastGeocoded = timestamp;
                tracking.geocodingStats = {
                    totalProcessed: result.stats.total,
                    successful: result.stats.successful,
                    failed: result.stats.failed,
                    lastService: geocoder.primaryService,
                    lastUpdate: timestamp,
                    serviceBreakdown: result.stats.service_stats,
                    dailyUsage: result.dailyUsage
                };
                
                await fs.writeFile(trackingFile, JSON.stringify(tracking, null, 2));
                console.log(`📊 Updated tracking with geocoding stats`);
                
            } catch (error) {
                console.log('⚠️ Could not update tracking file');
            }
            
            console.log('\n🎉 GEOCODING COMPLETED!');
            console.log(`📈 Success rate: ${result.stats.success_rate}%`);
            console.log(`⏱️ Duration: ${(result.stats.duration_seconds / 60).toFixed(2)} minutes`);
            
            if (result.dailyUsage) {
                console.log('\n📊 Daily API Usage:');
                Object.entries(result.dailyUsage).forEach(([service, usage]) => {
                    if (usage > 0) {
                        console.log(`   ${service}: ${usage} requests`);
                    }
                });
            }
            
            console.log(`\n📋 Next steps:`);
            console.log(`   1. Review results: node bfro-manager.js status`);
            console.log(`   2. Analyze services: node bfro-manager.js analyze`);
            console.log(`   3. Generate analysis: node bfro-manager.js process`);
            
            return result;
            
        } catch (error) {
            console.error('❌ Geocoding failed:', error.message);
            throw error;
        }
    }

    async processData(options = {}) {
        console.log('\n📊 PROCESSING DATA INTO ANALYSIS FORMATS');
        console.log('========================================');
        
        try {
            const inputFile = options.inputFile || path.join(this.dataDir, 'bfro_sightings.json');
            const result = await this.dataManager.processGeocodedData(inputFile, {
                includeSummary: options.includeSummary !== false
            });
            
            console.log('\n🎉 DATA PROCESSING COMPLETED!');
            console.log('📁 Files created:');
            Object.entries(result).forEach(([format, file]) => {
                if (file && format !== 'stats') {
                    console.log(`   ${format}: ${path.basename(file)}`);
                }
            });
            
            console.log('\n📊 Quality Summary:');
            console.log(`   Total reports: ${result.stats.total_sightings}`);
            console.log(`   Geocoded: ${result.stats.geocoded} (${result.stats.geocoding_rate}%)`);
            console.log(`   Quality distribution:`, result.stats.quality_distribution);
            
            return result;
            
        } catch (error) {
            console.error('❌ Data processing failed:', error.message);
            throw error;
        }
    }

    async listGeocodingServices() {
        console.log('\n📡 AVAILABLE GEOCODING SERVICES');
        console.log('===============================');
        console.log(`
🆓 NOMINATIM (OpenStreetMap)
   - Cost: Free
   - Rate limit: 1 request/second
   - Best for: Basic geocoding, structured addresses
   - Accuracy: Good for cities/towns, limited for descriptions
   - Setup: No API key required

💰 OPENCAGE GEOCODING API
   - Cost: Free tier 2,500/day, then $1/1000 requests
   - Rate limit: 1 request/second (free tier)
   - Best for: Balance of cost and accuracy
   - Accuracy: Very good for most locations
   - Setup: Requires API key from OpenCage

💰 GOOGLE MAPS GEOCODING API
   - Cost: Free tier 28,500 requests/month, then $5/1000 requests
   - Rate limit: 50 requests/second
   - Best for: Natural language descriptions, high accuracy
   - Accuracy: Excellent for all location types
   - Setup: Requires API key from Google Cloud Console

RECOMMENDATIONS:
• Start with OpenCage (best balance of cost/accuracy)
• Use cascading fallback: OpenCage → Google → Nominatim
• Test with small batches first

USAGE:
  node bfro-manager.js geocode --opencage-api-key=YOUR_KEY
  node bfro-manager.js geocode --opencage-api-key=YOUR_KEY --test
        `);
    }

    async clearGeocodingData(options = {}) {
        const db = new SightingsDatabase(this.dataDir);
        const reports = await db.load();

        if (reports.length === 0) {
            console.log('❌ No reports found — run a scrape first');
            return;
        }

        console.log(`📊 Found ${reports.length} reports`);

        const affected = reports.filter(hasAnyGeocodingData).length;
        if (affected === 0) {
            console.log('ℹ️  No geocoding data found to clear');
            return;
        }

        console.log(`🔍 ${affected} reports carry geocoding data`);

        if (!options.force) {
            console.log('⚠️  This permanently removes all geocoding data.');
            console.log('   Re-run with --force to confirm.');
            return;
        }

        const cleared = reports.map(report =>
            hasAnyGeocodingData(report) ? clearGeocodingFields(report) : report
        );

        // save() backs up before writing; the report count is unchanged, so the
        // shrink guard is satisfied without needing an override.
        const result = await db.save(cleared, { reason: 'before_clear' });

        console.log(`✅ Cleared geocoding data from ${affected} reports`);
        if (result.backupPath) {
            console.log(`💾 Backup: ${path.basename(result.backupPath)}`);
        }
    }
}

async function main() {
    const args = process.argv.slice(2);
    const command = args[0] || 'help';
    
    const options = {};
    args.forEach(arg => {
        if (arg.startsWith('--')) {
            const [key, value] = arg.slice(2).split('=');
            if (value) {
                options[key] = value;
            } else {
                options[key] = true;
            }
        }
    });
    
    const manager = new BFROManager({
        dataDir: options.dataDir || './bfro_data',
        logLevel: options.logLevel || 'INFO'
    });

    try {
        switch (command) {
            case 'full':
                console.log('🌎 Starting full database scrape...');
                await manager.scraper.performFullScrape();
                break;
                
            case 'update':
                console.log('🔄 Starting incremental update...');
                await manager.scraper.performIncrementalUpdate();
                break;
                
            case 'status':
                await manager.scraper.showStatus();
                await manager.showGeocodingStatus();
                break;

            case 'analyze':
                await manager.analyzeGeocodingServices();
                break;
                
            case 'geocode':
                if (options.services) {
                    await manager.listGeocodingServices();
                } else {
                    let fallbackServices = ['google', 'nominatim'];
                    if (options['fallback-services']) {
                        fallbackServices = options['fallback-services'].split(',').map(s => s.trim());
                    }
                    
                    // Parse clear-services option
                    let clearServices = null;
                    if (options['clear-services']) {
                        clearServices = options['clear-services'].split(',').map(s => s.trim());
                    }
                    
                    await manager.geocodeReports({
                        service: options.service || 'opencage',
                        googleApiKey: options['google-api-key'] || options['api-key'] || process.env.GOOGLE_GEOCODING_API_KEY,
                        opencageApiKey: options['opencage-api-key'] || process.env.OPENCAGE_API_KEY,
                        fallbackServices: fallbackServices,
                        delay: parseInt(options.delay) || 1000,
                        testMode: options.test,
                        force: options.force,
                        noFallback: options['no-fallback'],
                        forceRegeocode: options['force-regeocode'],
                        clearServices: clearServices,
                        clearAll: options['clear-all'],
                        clearLowConfidence: options['clear-low-confidence'],
                        enableQuotaProtection: options['no-quota-protection'] !== true,
                        maxFallbackQueries: parseInt(options['max-fallback-queries']) || 3
                    });
                }
                break;
                
            case 'process':
                await manager.processData({
                    inputFile: options.input,
                    includeSummary: !options['no-summary']
                });
                break;
                
            case 'clear':
                await manager.clearGeocodingData({
                    force: options.force
                });
                break;
                
            case 'test':
                await manager.scraper.testScrapeAlaska({ persist: options.persist === true });
                break;
                
            case 'help':
            default:
                console.log(`
🦶 BFRO COMPLETE DATA MANAGEMENT SYSTEM 🦶

Usage:
  node bfro-manager.js [command] [options]

SCRAPING COMMANDS:
  full                    - Perform initial full scrape of all reports (2-4 hours)
  update                  - Check for and scrape only new reports (10-30 minutes)  
  test                    - Dry-run scrape of a few Alaska reports (does not
                            modify the database; add --persist to save them)

DATA PROCESSING COMMANDS:
  geocode [options]       - Geocode location descriptions to coordinates
  clear [options]         - Clear all geocoding data from reports (requires --force)
  process [options]       - Convert data to analysis formats (GeoJSON, CSV, etc.)
  status                  - Show current database and geocoding status
  analyze                 - Analyze current geocoding service usage and costs

GEOCODING OPTIONS:
  --service=SERVICE           - Primary geocoding service: opencage, google, nominatim (default: opencage)
  --opencage-api-key=KEY      - OpenCage Geocoding API key
  --google-api-key=KEY        - Google Maps Geocoding API key
  --fallback-services=LIST    - Comma-separated fallback services (default: google,nominatim)
  --no-fallback              - Disable fallback services (use only primary)
  --delay=MS                 - Delay between requests (default: 1000ms)
  --test                     - Test mode: only process 10 reports
  --force                    - Skip confirmation for large batches

FORCE RE-GEOCODING OPTIONS:
  --force-regeocode          - Enable re-geocoding of existing coordinates
  --clear-services=LIST      - Clear specific services (e.g., google,nominatim)
  --clear-all               - Clear ALL existing geocoding data
  --clear-low-confidence    - Clear results with confidence < 0.4
  --max-fallback-queries=N  - Limit fallback attempts per report (default: 3)
  --no-quota-protection     - Disable daily quota monitoring

GEOCODING EXAMPLES:
  # Optimal configuration (recommended)
  node bfro-manager.js geocode --opencage-api-key=YOUR_KEY
  
  # Replace expensive Google results with OpenCage
  node bfro-manager.js geocode --force-regeocode --clear-services=google --opencage-api-key=YOUR_KEY
  
  # Clear all and start fresh with OpenCage
  node bfro-manager.js geocode --force-regeocode --clear-all --service=opencage --no-fallback --opencage-api-key=YOUR_KEY
  
  # Test configuration
  node bfro-manager.js geocode --opencage-api-key=YOUR_KEY --test
  
  # High accuracy with Google primary
  node bfro-manager.js geocode --service=google --google-api-key=YOUR_KEY
  
  # Free services only (lower accuracy)
  node bfro-manager.js geocode --service=nominatim --no-fallback

PROCESSING OPTIONS:
  --input=FILE            - Input file (default: bfro_sightings.json)
  --no-summary            - Exclude report summaries from GeoJSON

EXAMPLES:
  # Complete workflow for new setup
  node bfro-manager.js full
  node bfro-manager.js geocode --opencage-api-key=YOUR_KEY --test
  node bfro-manager.js geocode --opencage-api-key=YOUR_KEY
  node bfro-manager.js process
  
  # Regular updates
  node bfro-manager.js update
  node bfro-manager.js geocode --opencage-api-key=YOUR_KEY --force
  node bfro-manager.js process

  # Optimize costs by replacing Google results
  node bfro-manager.js analyze
  node bfro-manager.js geocode --force-regeocode --clear-services=google --opencage-api-key=YOUR_KEY

DIRECTORY STRUCTURE:
  bfro_data/
  ├── bfro_sightings.json     - Main database file
  ├── bfro_sightings.csv      - Analysis-ready CSV format
  ├── bfro_sightings.geojson  - Mapping data with coordinates
  ├── scrape_tracking.json    - Metadata and session history
  ├── cache/                  - Geocoding cache & backups
  └── logs/                   - Detailed session logs
                `);
        }
    } catch (error) {
        console.error('❌ Error:', error.message);
        process.exit(1);
    }
}

if (require.main === module) {
    main().catch(error => {
        console.error('❌ Fatal error:', error.message);
        process.exit(1);
    });
}

module.exports = BFROManager;
const axios = require('axios');
const fs = require('fs').promises;
const path = require('path');

class BFROGeocoder {
    constructor(options = {}) {
        console.log('DEBUG: BFROGeocoder constructor received options:', options);
        
        // ORIGINAL CODE - Set primary properties
        this.primaryService = options.primaryService || options.service || 'google';
        this.fallbackServices = options.fallbackServices || ['opencage', 'nominatim'];
        this.googleApiKey = options.googleApiKey || options.apiKey;
        this.opencageApiKey = options.opencageApiKey;
        this.delay = options.delay || 1000;
        this.maxRetries = options.maxRetries || 3;
        this.cacheFile = options.cacheFile || './geocoding_cache.json';
        this.cache = new Map();
        this.useFallback = options.useFallback !== false;
        
        console.log('DEBUG: Set primaryService to:', this.primaryService);
        
        // Track service usage stats
        this.serviceStats = {
            google: { attempts: 0, successful: 0, failed: 0 },
            opencage: { attempts: 0, successful: 0, failed: 0 },
            nominatim: { attempts: 0, successful: 0, failed: 0 }
        };
        
        // Track daily usage
        this.dailyUsage = {
            opencage: 0,
            google: 0,
            nominatim: 0
        };
        
        // Daily limits
        this.dailyLimits = {
            opencage: 2500,  // Free tier
            google: 28500,   // Free tier
            nominatim: Infinity
        };
        
        // Retry configuration
        this.maxFallbackQueries = options.maxFallbackQueries || 3;
        this.enableQuotaProtection = options.enableQuotaProtection !== false;
        
        // Ensure cache directory exists
        this.initializeCacheDir();
        
        // Service configurations
        this.serviceConfigs = {
            google: {
                url: 'https://maps.googleapis.com/maps/api/geocode/json',
                rateLimit: 50,
                dailyLimit: 28500,
                confidenceMultiplier: 1.0
            },
            opencage: {
                url: 'https://api.opencagedata.com/geocode/v1/json',
                rateLimit: 1,
                dailyLimit: 2500,
                confidenceMultiplier: 0.9
            },
            nominatim: {
                url: 'https://nominatim.openstreetmap.org/search',
                rateLimit: 1,
                dailyLimit: Infinity,
                confidenceMultiplier: 0.8
            }
        };
        
        // Validate API keys and adjust service if needed
        if (this.primaryService === 'google' && !this.googleApiKey) {
            console.warn('⚠️ Google geocoding requires an API key. Switching to Nominatim.');
            this.primaryService = 'nominatim';
        }
        
        if (this.primaryService === 'opencage' && !this.opencageApiKey) {
            console.warn('⚠️ OpenCage geocoding requires an API key. Switching to Nominatim.');
            this.primaryService = 'nominatim';
        }
        
        // Remove services from fallbacks if API keys are missing
        if (this.fallbackServices.includes('opencage') && !this.opencageApiKey) {
            console.warn('⚠️ OpenCage API key not provided. Removing from fallback services.');
            this.fallbackServices = this.fallbackServices.filter(s => s !== 'opencage');
        }
        
        if (this.fallbackServices.includes('google') && !this.googleApiKey) {
            this.fallbackServices = this.fallbackServices.filter(s => s !== 'google');
        }
        
        console.log(`🎯 Initialized geocoder: Primary=${this.primaryService}, Fallbacks=[${this.fallbackServices.join(', ')}]`);
    }

    // Add the rest of your methods here...
    async initializeCacheDir() {
        try {
            const cacheDir = path.dirname(this.cacheFile);
            await fs.mkdir(cacheDir, { recursive: true });
        } catch (error) {
            // Directory might already exist
        }
    }

    // Minimal geocodeReports method for testing
    async geocodeReports(reports) {
        console.log(`🌍 Starting geocoding of ${reports.length} reports`);
        console.log(`🎯 Primary service: ${this.primaryService}`);
        console.log(`⏱️ Rate limit: ${this.delay}ms between requests`);
        
        // Simple implementation - replace with your full logic
        const results = reports.map(report => ({
            ...report,
            latitude: 47.0 + Math.random(),
            longitude: -120.0 + Math.random(),
            confidence: 0.5,
            service: this.primaryService,
            geocoded: true
        }));

        return {
            reports: results,
            stats: {
                total: reports.length,
                successful: reports.length,
                failed: 0,
                success_rate: "100.00",
                duration_seconds: 5
            }
        };
    }
}

module.exports = BFROGeocoder;
const axios = require('axios');
const fs = require('fs').promises;
const path = require('path');

const {
    buildLocationQuery,
    createFallbackQueries,
    createRoadFocusedQueries,
    generateQueryHash
} = require('./lib/location-query');

const SERVICE_CONFIGS = {
    google: {
        url: 'https://maps.googleapis.com/maps/api/geocode/json',
        dailyLimit: 28500,
        confidenceMultiplier: 1.0,
        requiresKey: 'googleApiKey'
    },
    opencage: {
        url: 'https://api.opencagedata.com/geocode/v1/json',
        dailyLimit: 2500,
        confidenceMultiplier: 0.9,
        requiresKey: 'opencageApiKey'
    },
    nominatim: {
        url: 'https://nominatim.openstreetmap.org/search',
        dailyLimit: Infinity,
        confidenceMultiplier: 0.8,
        requiresKey: null
    }
};

const GOOGLE_ACCURACY_SCORES = {
    ROOFTOP: 1.0,
    RANGE_INTERPOLATED: 0.8,
    GEOMETRIC_CENTER: 0.6,
    APPROXIMATE: 0.4
};

// Continental US plus Alaska and Hawaii.
const US_BOUNDS = { south: 19.0, north: 72.0, west: -180.0, east: -66.0 };

const ACCEPT_IMMEDIATELY = 0.5; // primary result this good ends the search
const ACCEPT_FROM_FALLBACK = 0.7;

class QuotaExceededError extends Error {
    constructor(service, limit) {
        super(`Daily quota reached for ${service} (${limit} requests)`);
        this.name = 'QuotaExceededError';
        this.service = service;
    }
}

class BFROGeocoder {
    constructor(options = {}) {
        this.primaryService = options.primaryService || options.service || 'opencage';
        this.fallbackServices = options.fallbackServices || ['google', 'nominatim'];
        this.googleApiKey = options.googleApiKey || options.apiKey;
        this.opencageApiKey = options.opencageApiKey;
        this.delay = options.delay ?? 1000;
        this.maxRetries = options.maxRetries ?? 3;
        this.cacheFile = options.cacheFile || './geocoding_cache.json';
        this.useFallback = options.useFallback !== false;
        this.maxFallbackQueries = options.maxFallbackQueries ?? 3;
        this.enableQuotaProtection = options.enableQuotaProtection !== false;

        // Injectable so tests (and any future non-CLI caller) can silence output.
        this.log = options.logger || console;

        this.cache = new Map();

        this.serviceStats = {
            google: { attempts: 0, successful: 0, failed: 0 },
            opencage: { attempts: 0, successful: 0, failed: 0 },
            nominatim: { attempts: 0, successful: 0, failed: 0 }
        };

        this.dailyUsage = { google: 0, opencage: 0, nominatim: 0 };
        this.exhaustedServices = new Set();

        this.#resolveServices();

        this.log.log(
            `🎯 Geocoder: primary=${this.primaryService}` +
            (this.useFallback && this.fallbackServices.length > 0
                ? `, fallbacks=[${this.fallbackServices.join(', ')}]`
                : ', no fallbacks')
        );
    }

    hasKeyFor(service) {
        const required = SERVICE_CONFIGS[service]?.requiresKey;
        return !required || Boolean(this[required]);
    }

    // Drop services we have no key for, and fail loudly if nothing usable remains.
    #resolveServices() {
        if (!SERVICE_CONFIGS[this.primaryService]) {
            throw new Error(
                `Unknown geocoding service '${this.primaryService}'. ` +
                `Choose one of: ${Object.keys(SERVICE_CONFIGS).join(', ')}`
            );
        }

        this.fallbackServices = this.fallbackServices.filter(service => {
            if (!SERVICE_CONFIGS[service]) {
                this.log.warn(`⚠️ Ignoring unknown fallback service '${service}'`);
                return false;
            }
            if (!this.hasKeyFor(service)) {
                this.log.warn(`⚠️ No API key for ${service}; removing from fallbacks`);
                return false;
            }
            return true;
        });

        if (!this.hasKeyFor(this.primaryService)) {
            const replacement = this.fallbackServices[0] || 'nominatim';
            this.log.warn(
                `⚠️ No API key for ${this.primaryService}; falling back to ${replacement}`
            );
            this.fallbackServices = this.fallbackServices.filter(s => s !== replacement);
            this.primaryService = replacement;
        }

        if (!this.hasKeyFor(this.primaryService)) {
            throw new Error('No usable geocoding service: every candidate needs an API key.');
        }
    }

    async initializeCacheDir() {
        await fs.mkdir(path.dirname(this.cacheFile), { recursive: true });
    }

    async loadCache() {
        try {
            const raw = await fs.readFile(this.cacheFile, 'utf8');
            this.cache = new Map(Object.entries(JSON.parse(raw)));
            this.log.log(`📂 Loaded ${this.cache.size} cached geocoding results`);
        } catch (error) {
            if (error.code !== 'ENOENT') {
                this.log.warn(`⚠️ Could not read cache (${error.message}); starting fresh`);
            }
            this.cache = new Map();
        }
    }

    async saveCache() {
        await this.initializeCacheDir();
        // Write to a temp file first so an interrupted run cannot truncate the cache.
        const temp = `${this.cacheFile}.tmp`;
        await fs.writeFile(temp, JSON.stringify(Object.fromEntries(this.cache), null, 2));
        await fs.rename(temp, this.cacheFile);
    }

    #quotaAvailable(service) {
        if (!this.enableQuotaProtection) return true;
        if (this.exhaustedServices.has(service)) return false;

        const limit = SERVICE_CONFIGS[service].dailyLimit;
        if (this.dailyUsage[service] >= limit) {
            this.log.warn(`🛑 ${service} daily quota reached (${limit}); skipping it`);
            this.exhaustedServices.add(service);
            return false;
        }
        return true;
    }

    async geocodeWithGoogle(query) {
        const response = await axios.get(SERVICE_CONFIGS.google.url, {
            params: { address: query, key: this.googleApiKey }
        });

        if (response.data.status === 'OVER_QUERY_LIMIT') {
            throw new QuotaExceededError('google', SERVICE_CONFIGS.google.dailyLimit);
        }
        if (response.data.status !== 'OK' || response.data.results.length === 0) {
            return null;
        }

        const result = response.data.results[0];
        return {
            latitude: result.geometry.location.lat,
            longitude: result.geometry.location.lng,
            formatted_address: result.formatted_address,
            accuracy: result.geometry.location_type,
            confidence: (GOOGLE_ACCURACY_SCORES[result.geometry.location_type] || 0.3) *
                SERVICE_CONFIGS.google.confidenceMultiplier,
            service: 'google',
            place_id: result.place_id
        };
    }

    async geocodeWithOpenCage(query) {
        const response = await axios.get(SERVICE_CONFIGS.opencage.url, {
            params: { q: query, key: this.opencageApiKey, limit: 1, countrycode: 'us' }
        });

        if (response.data.results.length === 0) return null;

        const result = response.data.results[0];
        return {
            latitude: result.geometry.lat,
            longitude: result.geometry.lng,
            formatted_address: result.formatted,
            accuracy: result.components._type,
            confidence: (result.confidence / 10) * SERVICE_CONFIGS.opencage.confidenceMultiplier,
            service: 'opencage'
        };
    }

    async geocodeWithNominatim(query) {
        const response = await axios.get(SERVICE_CONFIGS.nominatim.url, {
            params: { q: query, format: 'json', countrycodes: 'us', limit: 1, addressdetails: 1 },
            headers: { 'User-Agent': 'BFRO-Geocoder/1.0 (research project)' }
        });

        if (response.data.length === 0) return null;

        const result = response.data[0];
        return {
            latitude: parseFloat(result.lat),
            longitude: parseFloat(result.lon),
            formatted_address: result.display_name,
            accuracy: result.type,
            confidence: parseFloat(result.importance || 0.5) *
                SERVICE_CONFIGS.nominatim.confidenceMultiplier,
            service: 'nominatim'
        };
    }

    isValidUSLocation(result) {
        return result.latitude >= US_BOUNDS.south && result.latitude <= US_BOUNDS.north &&
            result.longitude >= US_BOUNDS.west && result.longitude <= US_BOUNDS.east;
    }

    isValidStateLocation(result, expectedState) {
        if (!expectedState || !result.formatted_address) return true;
        return result.formatted_address.toLowerCase().includes(expectedState.toLowerCase());
    }

    async #callService(service, query) {
        switch (service) {
            case 'google': return this.geocodeWithGoogle(query);
            case 'opencage': return this.geocodeWithOpenCage(query);
            case 'nominatim': return this.geocodeWithNominatim(query);
            default: throw new Error(`Unknown service: ${service}`);
        }
    }

    async tryGeocode(query, service, expectedState) {
        if (!this.hasKeyFor(service) || !this.#quotaAvailable(service)) return null;

        for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
            this.serviceStats[service].attempts++;
            this.dailyUsage[service]++;

            try {
                const result = await this.#callService(service, query);

                if (!result) {
                    this.serviceStats[service].failed++;
                    return null;
                }

                if (!this.isValidUSLocation(result)) {
                    this.log.log(`❌ ${service}: result outside the US — ${result.formatted_address}`);
                    this.serviceStats[service].failed++;
                    return null;
                }

                if (!this.isValidStateLocation(result, expectedState)) {
                    this.log.log(
                        `❌ ${service}: expected ${expectedState}, got ${result.formatted_address}`
                    );
                    this.serviceStats[service].failed++;
                    return null;
                }

                this.serviceStats[service].successful++;
                return result;
            } catch (error) {
                this.serviceStats[service].failed++;

                if (error instanceof QuotaExceededError) {
                    this.exhaustedServices.add(service);
                    this.log.warn(`🛑 ${error.message}`);
                    return null;
                }

                this.log.warn(`⚠️ ${service} attempt ${attempt}/${this.maxRetries}: ${error.message}`);
                if (attempt === this.maxRetries) return null;
                await this.sleep(this.delay * attempt);
            }
        }
        return null;
    }

    /** Run one query through the primary service, then the fallback chain. */
    async tryServiceWithFallbacks(query, expectedState) {
        let best = await this.tryGeocode(query, this.primaryService, expectedState);
        if (best && best.confidence > ACCEPT_IMMEDIATELY) return best;
        if (!this.useFallback) return best;

        for (const service of this.fallbackServices) {
            const result = await this.tryGeocode(query, service, expectedState);
            if (!result) continue;

            if (!best || result.confidence > best.confidence) best = result;
            if (result.confidence > ACCEPT_FROM_FALLBACK) return result;
        }

        return best;
    }

    /**
     * Geocode one report, escalating through progressively coarser queries.
     * Every distinct query string is cached independently, including misses.
     */
    async geocodeLocation(report) {
        const primaryQuery = buildLocationQuery(report);
        const expectedState = report.stateName;
        const primaryKey = generateQueryHash(primaryQuery);

        if (this.cache.has(primaryKey)) {
            return { result: this.cache.get(primaryKey), query: primaryQuery, cached: true };
        }

        this.log.log(`🔍 ${primaryQuery}`);
        let result = await this.tryServiceWithFallbacks(primaryQuery, expectedState);
        let usedQuery = primaryQuery;

        if (!result) {
            const escalation = [
                ...createRoadFocusedQueries(report),
                ...createFallbackQueries(report)
            ].slice(0, this.maxFallbackQueries);

            for (const query of escalation) {
                const key = generateQueryHash(query);

                if (this.cache.has(key)) {
                    const cachedResult = this.cache.get(key);
                    if (cachedResult) {
                        result = cachedResult;
                        usedQuery = query;
                        break;
                    }
                    continue;
                }

                this.log.log(`🔄 ${query}`);
                result = await this.tryServiceWithFallbacks(query, expectedState);
                this.cache.set(key, result);

                if (result) {
                    usedQuery = query;
                    break;
                }
            }
        }

        this.cache.set(primaryKey, result);
        await this.sleep(this.delay);

        return { result, query: usedQuery, cached: false };
    }

    sleep(ms) {
        return ms > 0 ? new Promise(resolve => setTimeout(resolve, ms)) : Promise.resolve();
    }

    async geocodeReports(reports, options = {}) {
        await this.loadCache();

        const startTime = Date.now();
        const results = [];
        let successful = 0;
        let failed = 0;
        let cached = 0;
        let skipped = 0;

        this.log.log(`🌍 Geocoding ${reports.length} reports`);

        for (let i = 0; i < reports.length; i++) {
            const report = reports[i];

            if (report.latitude && report.longitude && !report.geocode_failed) {
                results.push(report);
                skipped++;
                continue;
            }

            this.log.log(`[${i + 1}/${reports.length}] Report ${report.reportNumber || report.id}`);

            const { result, query, cached: wasCached } = await this.geocodeLocation(report);
            const geocodedAt = new Date().toISOString();

            if (result) {
                results.push({
                    ...report,
                    ...result,
                    geocoded_query: query,
                    geocoded_at: geocodedAt,
                    geocoded: true,
                    geocode_failed: false
                });
                successful++;
                if (wasCached) cached++;

                this.log.log(
                    `   ✅ ${result.formatted_address} ` +
                    `[${result.service}, ${(result.confidence * 100).toFixed(1)}%${wasCached ? ', cached' : ''}]`
                );
            } else {
                results.push({
                    ...report,
                    geocode_failed: true,
                    geocoded_query: query,
                    geocoded_at: geocodedAt,
                    geocoded: false
                });
                failed++;
                this.log.log('   ❌ No result');
            }

            if ((i + 1) % 100 === 0) {
                await this.saveCache();
                if (options.onProgress) options.onProgress({ processed: i + 1, successful, failed });
            }
        }

        await this.saveCache();

        const attempted = reports.length - skipped;
        const stats = {
            total: reports.length,
            successful,
            failed,
            cached,
            skipped,
            duration_seconds: (Date.now() - startTime) / 1000,
            success_rate: attempted > 0 ? (successful / attempted * 100).toFixed(2) : '0.00',
            service_stats: this.serviceStats
        };

        this.printServiceStats();

        return { reports: results, stats, dailyUsage: this.dailyUsage };
    }

    printServiceStats() {
        const used = Object.entries(this.serviceStats).filter(([, s]) => s.attempts > 0);

        if (used.length === 0) {
            this.log.log('\n📊 No geocoding requests were made.');
            return;
        }

        this.log.log('\n📊 SERVICE USAGE:');
        for (const [service, stats] of used) {
            const rate = (stats.successful / stats.attempts * 100).toFixed(1);
            this.log.log(`   ${service}: ${stats.successful}/${stats.attempts} (${rate}%)`);
        }
    }
}

module.exports = BFROGeocoder;
module.exports.QuotaExceededError = QuotaExceededError;
module.exports.SERVICE_CONFIGS = SERVICE_CONFIGS;

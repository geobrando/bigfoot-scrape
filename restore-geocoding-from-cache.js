// Repopulate reports from the geocoding cache without spending API calls.
//
// This script used to check only the primary query. The geocoder escalates
// through road-focused and progressively coarser queries and caches each rung
// separately, so most cache entries are for a fallback query, not the primary
// one — only 159 of 5,202 reports matched. Walking the same ladder the geocoder
// walks recovers 2,771. The query builders are now imported rather than
// reimplemented here, so the two cannot drift apart again.

const fs = require('fs').promises;
const path = require('path');

const {
    buildLocationQuery,
    createRoadFocusedQueries,
    createFallbackQueries,
    generateQueryHash
} = require('./lib/location-query');
const { SightingsDatabase } = require('./lib/database');

const DATA_DIR = './bfro_data';
const CACHE_FILE = path.join(DATA_DIR, 'cache', 'geocoding_cache.json');

function lookup(cache, query) {
    // Historical caches were keyed by the raw query before hashing was
    // introduced, so both forms are accepted.
    return cache[generateQueryHash(query)] ?? cache[query.toLowerCase().trim()] ?? cache[query];
}

/**
 * Walk the geocoder's query ladder, most specific first, and return the first
 * cached hit. Returns { hit, query } with hit === null for a cached failure and
 * undefined for "not in the cache at all".
 */
function findInCache(cache, report) {
    const ladder = [
        buildLocationQuery(report),
        ...createRoadFocusedQueries(report),
        ...createFallbackQueries(report)
    ];

    let sawCachedFailure = false;

    for (const query of ladder) {
        const hit = lookup(cache, query);
        if (hit === undefined) continue;
        if (hit === null) { sawCachedFailure = true; continue; }
        return { hit, query };
    }

    return { hit: sawCachedFailure ? null : undefined, query: ladder[0] };
}

async function restoreGeocodingFromCache({ dryRun = false } = {}) {
    console.log('🔄 RESTORING GEOCODING RESULTS FROM CACHE');
    console.log('==========================================');

    const cache = JSON.parse(await fs.readFile(CACHE_FILE, 'utf8'));
    console.log(`📂 Cache holds ${Object.keys(cache).length} entries`);

    const db = new SightingsDatabase(DATA_DIR);
    const reports = await db.load();
    console.log(`📊 Loaded ${reports.length} reports`);

    let restored = 0;
    let alreadyGeocoded = 0;
    let notFound = 0;
    let cachedMisses = 0;

    const updated = reports.map(report => {
        if (report.latitude && report.longitude && !report.geocode_failed) {
            alreadyGeocoded++;
            return report;
        }

        const { hit, query } = findInCache(cache, report);

        if (hit === undefined) {
            notFound++;
            return report;
        }

        // A null entry is a cached failure, not a missing entry.
        if (hit === null) {
            cachedMisses++;
            return report;
        }

        restored++;
        return {
            ...report,
            latitude: hit.latitude,
            longitude: hit.longitude,
            confidence: hit.confidence,
            service: hit.service,
            formatted_address: hit.formatted_address,
            accuracy: hit.accuracy,
            place_id: hit.place_id,
            geocoded: true,
            geocode_failed: false,
            geocoded_at: hit.geocoded_at || new Date().toISOString(),
            geocoded_query: query,
            restored_from_cache: true
        };
    });

    console.log(`\n✅ Restored from cache:   ${restored}`);
    console.log(`⭐ Already geocoded:      ${alreadyGeocoded}`);
    console.log(`🚫 Cached failures:       ${cachedMisses}`);
    console.log(`❌ No cache entry:        ${notFound}`);

    if (dryRun) {
        console.log('\n(dry run — no changes written)');
        return { restored, notFound };
    }

    if (restored === 0) {
        console.log('\nNothing to write.');
        return { restored, notFound };
    }

    const result = await db.save(updated, { reason: 'before_cache_restore' });
    console.log(`\n💾 Updated bfro_sightings.json`);
    if (result.backupPath) {
        console.log(`🔗 Backup: ${path.basename(result.backupPath)}`);
    }

    const byService = {};
    for (const report of updated) {
        if (report.service) byService[report.service] = (byService[report.service] || 0) + 1;
    }
    console.log('\n📊 Service breakdown:');
    for (const [service, count] of Object.entries(byService)) {
        console.log(`   ${service}: ${count}`);
    }

    const stillMissing = notFound + cachedMisses;
    if (stillMissing > 0) {
        console.log(`\n💡 ${stillMissing} reports still need geocoding:`);
        console.log('   node bfro-manager.js geocode');
    }

    return { restored, notFound };
}

async function main() {
    const args = process.argv.slice(2);

    if (args.includes('--dry-run')) {
        await restoreGeocodingFromCache({ dryRun: true });
        return;
    }

    if (!args.includes('--force')) {
        console.log('⚠️  Restores geocoding results from cache into bfro_sightings.json.');
        console.log('   A backup is created first.');
        console.log('   Use --dry-run to preview, or --force to proceed.');
        return;
    }

    await restoreGeocodingFromCache();
}

if (require.main === module) {
    main().catch(error => {
        console.error('❌ Restore failed:', error.message);
        process.exit(1);
    });
}

module.exports = { restoreGeocodingFromCache };

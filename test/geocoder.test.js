const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs').promises;
const os = require('os');
const path = require('path');

const axios = require('axios');
const BFROGeocoder = require('../bfro-geocoder');

// Every test stubs axios.get, so no test in this file makes a network request
// or spends money on a paid geocoding API.
function stubAxios(handler) {
    const original = axios.get;
    const calls = [];
    axios.get = async (url, config) => {
        calls.push({ url, params: config?.params });
        return handler(url, config, calls.length);
    };
    return {
        calls,
        restore: () => { axios.get = original; }
    };
}

const opencageHit = (confidence = 8) => ({
    data: { results: [{
        geometry: { lat: 47.5, lng: -122.3 },
        formatted: 'Forks, Washington, USA',
        components: { _type: 'town' },
        confidence
    }] }
});

const opencageMiss = () => ({ data: { results: [] } });

const googleHit = (locationType = 'ROOFTOP') => ({
    data: { status: 'OK', results: [{
        geometry: { location: { lat: 47.6, lng: -122.4 }, location_type: locationType },
        formatted_address: 'Forks, Washington, USA',
        place_id: 'abc123'
    }] }
});

async function tempCache() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bfro-geo-'));
    return path.join(dir, 'cache.json');
}

// Silences the geocoder's progress output; the node:test runner's IPC channel
// cannot cope with the volume it emits per report.
const silent = { log() {}, warn() {}, error() {} };

function geocoder(overrides = {}) {
    return new BFROGeocoder({
        service: 'opencage',
        opencageApiKey: 'test-key',
        fallbackServices: [],
        delay: 0,
        cacheFile: '/tmp/unused-cache.json',
        logger: silent,
        ...overrides
    });
}

const report = (extra = {}) => ({
    id: '1',
    reportNumber: '1',
    locationDetails: 'Near the old quarry',
    nearestTown: 'Forks',
    countyName: 'Clallam',
    stateName: 'Washington',
    ...extra
});

// The shipped bfro-geocoder.js returned Math.random() coordinates for every
// report. This is the guard against that ever being true again.
test('does not invent coordinates when every service misses', async () => {
    const stub = stubAxios(() => opencageMiss());
    try {
        const g = geocoder({ cacheFile: await tempCache() });
        const { reports } = await g.geocodeReports([report()]);

        assert.equal(reports[0].geocode_failed, true);
        assert.equal(reports[0].geocoded, false);
        assert.equal(reports[0].latitude, undefined);
        assert.equal(reports[0].longitude, undefined);
    } finally {
        stub.restore();
    }
});

test('produces identical output for identical input', async () => {
    const stub = stubAxios(() => opencageHit());
    try {
        const first = await geocoder({ cacheFile: await tempCache() })
            .geocodeReports([report()]);
        const second = await geocoder({ cacheFile: await tempCache() })
            .geocodeReports([report()]);

        assert.equal(first.reports[0].latitude, second.reports[0].latitude);
        assert.equal(first.reports[0].longitude, second.reports[0].longitude);
    } finally {
        stub.restore();
    }
});

test('writes the coordinates the service actually returned', async () => {
    const stub = stubAxios(() => opencageHit());
    try {
        const g = geocoder({ cacheFile: await tempCache() });
        const { reports } = await g.geocodeReports([report()]);

        assert.equal(reports[0].latitude, 47.5);
        assert.equal(reports[0].longitude, -122.3);
        assert.equal(reports[0].service, 'opencage');
        assert.equal(reports[0].geocoded, true);
    } finally {
        stub.restore();
    }
});

test('skips reports that already have coordinates', async () => {
    const stub = stubAxios(() => { throw new Error('should not be called'); });
    try {
        const g = geocoder({ cacheFile: await tempCache() });
        const { stats } = await g.geocodeReports([
            report({ latitude: 47.0, longitude: -122.0 })
        ]);

        assert.equal(stats.skipped, 1);
        assert.equal(stub.calls.length, 0);
    } finally {
        stub.restore();
    }
});

test('re-geocodes a report whose previous attempt failed', async () => {
    const stub = stubAxios(() => opencageHit());
    try {
        const g = geocoder({ cacheFile: await tempCache() });
        const { stats } = await g.geocodeReports([report({ geocode_failed: true })]);
        assert.equal(stats.skipped, 0);
        assert.equal(stats.successful, 1);
    } finally {
        stub.restore();
    }
});

test('rejects a result outside the United States', async () => {
    const stub = stubAxios(() => ({
        data: { results: [{
            geometry: { lat: 51.5, lng: -0.12 },
            formatted: 'London, England',
            components: { _type: 'city' },
            confidence: 9
        }] }
    }));
    try {
        const g = geocoder({ cacheFile: await tempCache() });
        const { reports } = await g.geocodeReports([report()]);
        assert.equal(reports[0].geocode_failed, true);
    } finally {
        stub.restore();
    }
});

// State validation existed but geocodeLocation never passed expectedState
// through, so it was dead code on the main path.
test('rejects a result in the wrong state', async () => {
    const stub = stubAxios(() => ({
        data: { results: [{
            geometry: { lat: 44.0, lng: -120.5 },
            formatted: 'Bend, Oregon, USA',
            components: { _type: 'city' },
            confidence: 9
        }] }
    }));
    try {
        const g = geocoder({ cacheFile: await tempCache() });
        const { reports } = await g.geocodeReports([report({ stateName: 'Washington' })]);
        assert.equal(reports[0].geocode_failed, true, 'Oregon result for a Washington report');
    } finally {
        stub.restore();
    }
});

test('falls back to the next service when the primary misses', async () => {
    const stub = stubAxios(url =>
        url.includes('opencagedata') ? opencageMiss() : googleHit()
    );
    try {
        const g = geocoder({
            fallbackServices: ['google'],
            googleApiKey: 'g-key',
            cacheFile: await tempCache()
        });
        const { reports } = await g.geocodeReports([report()]);

        assert.equal(reports[0].service, 'google');
        assert.equal(reports[0].latitude, 47.6);
    } finally {
        stub.restore();
    }
});

test('does not consult fallbacks when they are disabled', async () => {
    const stub = stubAxios(url => {
        if (url.includes('googleapis')) throw new Error('google must not be called');
        return opencageMiss();
    });
    try {
        const g = geocoder({
            fallbackServices: ['google'],
            googleApiKey: 'g-key',
            useFallback: false,
            cacheFile: await tempCache()
        });
        await g.geocodeReports([report()]);

        assert.ok(stub.calls.every(c => !c.url.includes('googleapis')));
    } finally {
        stub.restore();
    }
});

test('caches results, including misses, across reports', async () => {
    const stub = stubAxios(() => opencageHit());
    try {
        const cacheFile = await tempCache();
        const g = geocoder({ cacheFile });
        await g.geocodeReports([report({ id: '1' }), report({ id: '2' })]);

        // Same location for both reports, so the second must come from cache.
        assert.equal(stub.calls.length, 1, 'second identical query should hit the cache');

        const saved = JSON.parse(await fs.readFile(cacheFile, 'utf8'));
        assert.equal(Object.keys(saved).length, 1);
    } finally {
        stub.restore();
    }
});

test('reloads a cache written by a previous run', async () => {
    const cacheFile = await tempCache();

    let stub = stubAxios(() => opencageHit());
    try {
        await geocoder({ cacheFile }).geocodeReports([report()]);
    } finally {
        stub.restore();
    }

    stub = stubAxios(() => { throw new Error('should not call the API'); });
    try {
        const { reports, stats } = await geocoder({ cacheFile })
            .geocodeReports([report({ id: '9' })]);

        assert.equal(stats.cached, 1);
        assert.equal(reports[0].latitude, 47.5);
        assert.equal(stub.calls.length, 0);
    } finally {
        stub.restore();
    }
});

test('stops using a service once its daily quota is exhausted', async () => {
    const stub = stubAxios(() => ({
        data: { status: 'OVER_QUERY_LIMIT', results: [] }
    }));
    try {
        const g = new BFROGeocoder({
            service: 'google',
            googleApiKey: 'g-key',
            fallbackServices: [],
            delay: 0,
            cacheFile: await tempCache(),
            logger: silent
        });

        await g.geocodeReports([report({ id: '1' }), report({ id: '2', nearestTown: 'Elsewhere' })]);
        assert.ok(g.exhaustedServices.has('google'));
    } finally {
        stub.restore();
    }
});

test('reports daily usage back to the caller', async () => {
    const stub = stubAxios(() => opencageHit());
    try {
        const g = geocoder({ cacheFile: await tempCache() });
        const { dailyUsage } = await g.geocodeReports([report()]);
        assert.equal(dailyUsage.opencage, 1);
    } finally {
        stub.restore();
    }
});

test('drops a service with no API key instead of calling it unauthenticated', () => {
    const g = new BFROGeocoder({
        service: 'opencage',
        opencageApiKey: 'key',
        fallbackServices: ['google'], // no google key supplied
        cacheFile: '/tmp/x.json',
        logger: silent
    });
    assert.ok(!g.fallbackServices.includes('google'));
});

test('switches away from a keyless primary service', () => {
    const g = new BFROGeocoder({
        service: 'google', // no key
        fallbackServices: ['nominatim'],
        cacheFile: '/tmp/x.json',
        logger: silent
    });
    assert.equal(g.primaryService, 'nominatim');
});

test('rejects an unknown service name outright', () => {
    assert.throws(
        () => new BFROGeocoder({ service: 'mapquest', cacheFile: '/tmp/x.json', logger: silent }),
        /Unknown geocoding service/
    );
});

test('a corrupt cache file does not abort the run', async () => {
    const cacheFile = await tempCache();
    await fs.writeFile(cacheFile, '{ not json');

    const stub = stubAxios(() => opencageHit());
    try {
        const { stats } = await geocoder({ cacheFile }).geocodeReports([report()]);
        assert.equal(stats.successful, 1);
    } finally {
        stub.restore();
    }
});

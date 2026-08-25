const test = require('node:test');
const assert = require('node:assert');

const BFRODataManager = require('../bfro-data-manager');

const manager = new BFRODataManager('/tmp/bfro-data-manager-test');

const sighting = (extra = {}) => ({
    id: '1',
    reportNumber: '1',
    reportTitle: 'A sighting',
    stateName: 'Washington',
    stateCode: 'wa',
    countyName: 'Clallam',
    ...extra
});

function parseCsv(text) {
    // Minimal RFC 4180 reader, enough to verify our own encoding round-trips.
    const rows = [];
    let row = [];
    let field = '';
    let inQuotes = false;

    for (let i = 0; i < text.length; i++) {
        const char = text[i];
        if (inQuotes) {
            if (char === '"') {
                if (text[i + 1] === '"') { field += '"'; i++; }
                else inQuotes = false;
            } else field += char;
        } else if (char === '"') inQuotes = true;
        else if (char === ',') { row.push(field); field = ''; }
        else if (char === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
        else field += char;
    }
    if (field.length > 0 || row.length > 0) { row.push(field); rows.push(row); }
    return rows;
}

test('every CSV row has the same column count as the header', () => {
    const csv = manager.createAnalysisCSV([
        sighting({ observed: 'He said "it was big", then left' }),
        sighting({ id: '2', nearestTown: "Coeur d'Alene" }),
        sighting({ id: '3', observed: 'Line one\nline two' }),
        sighting({ id: '4', timeAndConditions: 'commas, everywhere, here' })
    ]);

    const rows = parseCsv(csv);
    const width = rows[0].length;

    assert.equal(rows.length, 5, 'header plus four data rows');
    for (const row of rows) {
        assert.equal(row.length, width);
    }
});

// A quote in any non-narrative column used to corrupt the file from that row on.
test('a quote in a short column does not corrupt the CSV', () => {
    const csv = manager.createAnalysisCSV([
        sighting({ nearestTown: 'The "Old" Mill' }),
        sighting({ id: '2', nearestTown: 'Forks' })
    ]);

    const rows = parseCsv(csv);
    const townIndex = rows[0].indexOf('nearestTown');

    assert.equal(rows[1][townIndex], 'The "Old" Mill');
    assert.equal(rows[2][townIndex], 'Forks', 'the following row must still align');
});

test('CSV publishes month rather than the never-populated timeOfDay', () => {
    const csv = manager.createAnalysisCSV([sighting({ month: 'June' })]);
    const rows = parseCsv(csv);

    assert.ok(rows[0].includes('month'));
    assert.ok(!rows[0].includes('timeOfDay'));
    assert.equal(rows[1][rows[0].indexOf('month')], 'June');
});

test('year comes from the YEAR field, including free-text forms', () => {
    const csv = manager.createAnalysisCSV([
        sighting({ year: "Early 1990's" }),
        sighting({ id: '2', year: '2003' }),
        sighting({ id: '3', date: 'June 1985' })
    ]);

    const rows = parseCsv(csv);
    const yearIndex = rows[0].indexOf('year');

    assert.equal(rows[1][yearIndex], '1990');
    assert.equal(rows[2][yearIndex], '2003');
    assert.equal(rows[3][yearIndex], '1985', 'falls back to the date string');
});

test('GeoJSON includes only sightings with coordinates', () => {
    const geojson = manager.createGeoJSON([
        sighting({ latitude: 47.5, longitude: -122.3 }),
        sighting({ id: '2' }),
        sighting({ id: '3', latitude: 48.0, longitude: -123.0 })
    ]);

    assert.equal(geojson.type, 'FeatureCollection');
    assert.equal(geojson.features.length, 2);
});

test('GeoJSON coordinates are [longitude, latitude]', () => {
    const geojson = manager.createGeoJSON([
        sighting({ latitude: 47.5, longitude: -122.3 })
    ]);

    assert.deepEqual(geojson.features[0].geometry.coordinates, [-122.3, 47.5]);
});

test('GeoJSON omits the narrative unless asked for it', () => {
    const withNarrative = sighting({ latitude: 47.5, longitude: -122.3, observed: 'a story' });

    assert.equal(
        manager.createGeoJSON([withNarrative]).features[0].properties.summary,
        null
    );
    assert.equal(
        manager.createGeoJSON([withNarrative], { includeSummary: true })
            .features[0].properties.summary,
        'a story'
    );
});

test('quality scoring rewards coordinates and penalises their absence', () => {
    const geocoded = manager.assessDataQuality(
        sighting({ latitude: 47.5, longitude: -122.3, confidence: 0.9 })
    );
    const plain = manager.assessDataQuality(sighting());

    assert.ok(geocoded.score > plain.score);
    assert.ok(geocoded.strengths.includes('geocoded'));
    assert.ok(plain.issues.includes('not_geocoded'));
});

test('an empty dataset produces a header-only CSV and an empty collection', () => {
    const rows = parseCsv(manager.createAnalysisCSV([]));
    assert.equal(rows.length, 1);

    const geojson = manager.createGeoJSON([]);
    assert.equal(geojson.features.length, 0);
    assert.equal(geojson.metadata.total_features, 0);
});

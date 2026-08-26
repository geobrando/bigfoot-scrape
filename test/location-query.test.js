const test = require('node:test');
const assert = require('node:assert');

const {
    formatRoadReference,
    buildLocationQuery,
    createFallbackQueries,
    createRoadFocusedQueries,
    generateQueryHash
} = require('../lib/location-query');

test('expands road type abbreviations at the end of a name', () => {
    assert.equal(formatRoadReference('Hwy 101'), 'Highway 101');
    assert.equal(formatRoadReference('Old Mill Rd'), 'Old Mill Road');
    assert.equal(formatRoadReference('Main St'), 'Main Street');
});

test('expands a leading abbreviation only before a route number', () => {
    assert.equal(formatRoadReference('Hwy 101'), 'Highway 101');
    // "St Helens" must not become "Street Helens".
    assert.equal(formatRoadReference('St Helens'), 'St Helens Road');
});

test('tolerates a trailing period on the abbreviation', () => {
    assert.equal(formatRoadReference('Main St.'), 'Main Street');
});

test('appends a road type to a bare name', () => {
    assert.equal(formatRoadReference('Old Logging'), 'Old Logging Road');
});

test('leaves route designators and numbers alone', () => {
    assert.equal(formatRoadReference('I-90'), 'I-90');
    assert.equal(formatRoadReference('US-2'), 'US-2');
    assert.equal(formatRoadReference('5'), '5');
});

test('does not double up an existing road type', () => {
    assert.equal(formatRoadReference('Forest Service Road'), 'Forest Service Road');
    assert.equal(formatRoadReference('Skyline Trail'), 'Skyline Trail');
});

test('returns null for empty or non-string input', () => {
    assert.equal(formatRoadReference(''), null);
    assert.equal(formatRoadReference('   '), null);
    assert.equal(formatRoadReference(null), null);
    assert.equal(formatRoadReference(undefined), null);
    assert.equal(formatRoadReference(42), null);
});

test('builds a query from most specific to least', () => {
    const query = buildLocationQuery({
        locationDetails: 'Near the old quarry',
        nearestRoad: 'Hwy 101',
        nearestTown: 'Forks',
        countyName: 'Clallam',
        stateName: 'Washington'
    });

    assert.equal(
        query,
        'Near the old quarry, Highway 101, Forks, Clallam County, Washington, USA'
    );
});

test('omits missing components without leaving empty segments', () => {
    const query = buildLocationQuery({ stateName: 'Oregon' });
    assert.equal(query, 'Oregon, USA');
    assert.ok(!query.includes(', ,'));
});

test('fallback queries get progressively coarser and end at the state', () => {
    const queries = createFallbackQueries({
        nearestRoad: 'Hwy 101',
        nearestTown: 'Forks',
        countyName: 'Clallam',
        stateName: 'Washington'
    });

    assert.ok(queries.length > 1);
    assert.equal(queries.at(-1), 'Washington, USA');
    assert.ok(queries[0].length > queries.at(-1).length);
});

test('road-focused queries are empty without a road', () => {
    assert.deepEqual(
        createRoadFocusedQueries({ nearestTown: 'Forks', stateName: 'Washington' }),
        []
    );
});

test('query hash is stable, case-insensitive and 16 chars', () => {
    const hash = generateQueryHash('Forks, Washington, USA');

    assert.equal(hash.length, 16);
    assert.equal(hash, generateQueryHash('  forks, washington, usa  '));
    assert.notEqual(hash, generateQueryHash('Forks, Oregon, USA'));
});

// The cache is keyed on buildLocationQuery's output, so this pins the format.
// If this test fails, every cached geocoding result has been invalidated.
test('cache key for a known report shape does not drift', () => {
    const query = buildLocationQuery({
        locationDetails: 'East side of Prince William Sound',
        nearestTown: 'Valdez',
        countyName: 'Valdez-Chitina-Whittier',
        stateName: 'Alaska'
    });

    assert.equal(
        query,
        'East side of Prince William Sound, Valdez, Valdez-Chitina-Whittier County, Alaska, USA'
    );
    assert.equal(generateQueryHash(query), generateQueryHash(query));
});

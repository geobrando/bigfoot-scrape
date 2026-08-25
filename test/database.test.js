const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs').promises;
const os = require('os');
const path = require('path');

const { SightingsDatabase, DatabaseShrinkError } = require('../lib/database');

async function tempDb(initial) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bfro-test-'));
    const db = new SightingsDatabase(dir);
    if (initial) {
        await fs.writeFile(db.file, JSON.stringify(initial));
    }
    return db;
}

const reports = count =>
    Array.from({ length: count }, (_, i) => ({ id: String(i), title: `report ${i}` }));

test('load returns an empty array when no database exists', async () => {
    const db = await tempDb();
    assert.deepEqual(await db.load(), []);
});

test('load throws on a corrupt database rather than reporting it empty', async () => {
    const db = await tempDb();
    await fs.writeFile(db.file, '{ not json');
    await assert.rejects(() => db.load(), /Could not read/);
});

// This is the `test` command's old failure mode: scrape ~100 Alaska reports,
// then overwrite a 5,000-report database with them.
test('refuses a write that drops most of the database', async () => {
    const db = await tempDb(reports(5000));
    await assert.rejects(() => db.save(reports(100)), DatabaseShrinkError);
    assert.equal(await db.count(), 5000, 'database must be untouched');
});

test('allows a destructive write when explicitly permitted', async () => {
    const db = await tempDb(reports(5000));
    await db.save(reports(100), { allowShrink: true });
    assert.equal(await db.count(), 100);
});

test('allows small shrinks such as deduplication', async () => {
    const db = await tempDb(reports(1000));
    await db.save(reports(950));
    assert.equal(await db.count(), 950);
});

test('backs up the previous contents before overwriting', async () => {
    const db = await tempDb(reports(100));
    const result = await db.save(reports(100), { reason: 'unit' });

    assert.ok(result.backupPath, 'a backup path should be returned');
    const backed = JSON.parse(await fs.readFile(result.backupPath, 'utf8'));
    assert.equal(backed.length, 100);
    assert.match(path.basename(result.backupPath), /^bfro_sightings_unit_/);
});

test('does not create a backup when there is nothing to lose', async () => {
    const db = await tempDb();
    const result = await db.save(reports(10));
    assert.equal(result.backupPath, null);
});

test('merge adds new reports and leaves existing ones alone', async () => {
    const db = await tempDb([{ id: '1', title: 'original', latitude: 47 }]);

    const result = await db.merge([
        { id: '1', title: 'rescraped' },
        { id: '2', title: 'brand new' }
    ]);

    assert.equal(result.added, 1);
    assert.equal(result.updated, 0);

    const saved = await db.load();
    assert.equal(saved.find(r => r.id === '1').title, 'original');
    assert.equal(saved.length, 2);
});

test('merge with overwrite preserves geocoding the scraper cannot produce', async () => {
    const db = await tempDb([
        { id: '1', title: 'original', latitude: 47.5, longitude: -122.3, service: 'opencage' }
    ]);

    await db.merge([{ id: '1', title: 'rescraped' }], { overwrite: true });

    const [saved] = await db.load();
    assert.equal(saved.title, 'rescraped');
    assert.equal(saved.latitude, 47.5, 'coordinates must survive a re-scrape');
    assert.equal(saved.service, 'opencage');
});

test('merge never trips the shrink guard', async () => {
    const db = await tempDb(reports(5000));
    const result = await db.merge([{ id: 'new', title: 'x' }]);
    assert.equal(result.total, 5001);
});

test('save rejects a non-array', async () => {
    const db = await tempDb();
    await assert.rejects(() => db.save({ id: '1' }), TypeError);
});

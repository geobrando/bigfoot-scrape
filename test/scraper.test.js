const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs').promises;
const os = require('os');
const path = require('path');

const BFROScraper = require('../bfro-scraper');

async function tempScraper(initialReports) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bfro-scraper-'));
    const scraper = new BFROScraper({ dataDir: dir, delay: 0, logLevel: 'ERROR' });
    if (initialReports) {
        await fs.mkdir(dir, { recursive: true });
        await fs.writeFile(scraper.sightingsFile, JSON.stringify(initialReports));
    }
    return scraper;
}

const reports = count =>
    Array.from({ length: count }, (_, i) => ({ id: String(i), title: `report ${i}` }));

// The `test` command scraped ~6 Alaska reports and wrote them straight over
// bfro_sightings.json, wiping a 5,000-report database with no backup.
test('saveSightingsData merges rather than replacing the database', async () => {
    const scraper = await tempScraper(reports(5000));

    await scraper.saveSightingsData([
        { id: 'ak-1', title: 'alaska report', stateCode: 'ak' }
    ]);

    const saved = await scraper.db.load();
    assert.equal(saved.length, 5001, 'existing reports must survive');
    assert.ok(saved.some(r => r.id === 'ak-1'));
});

test('saveSightingsData does not duplicate a report already present', async () => {
    const scraper = await tempScraper([{ id: '1', title: 'original' }]);

    await scraper.saveSightingsData([{ id: '1', title: 'rescraped' }]);
    await scraper.saveSightingsData([{ id: '1', title: 'rescraped again' }]);

    const saved = await scraper.db.load();
    assert.equal(saved.length, 1);
    assert.equal(saved[0].title, 'original', 'existing data wins without overwrite');
});

test('a re-scrape does not clobber coordinates the geocoder added', async () => {
    const scraper = await tempScraper([
        { id: '1', title: 'old', latitude: 47.5, longitude: -122.3, service: 'opencage' }
    ]);

    await scraper.saveSightingsData([{ id: '1', title: 'new' }], { overwrite: true });

    const [saved] = await scraper.db.load();
    assert.equal(saved.title, 'new');
    assert.equal(saved.latitude, 47.5);
});

// A full scrape is an authoritative refresh. Merging without overwrite meant a
// re-scrape added new reports but silently left every existing one untouched,
// so re-scraping to pick up a parser fix did nothing.
test('a full scrape refreshes existing reports, not just new ones', async () => {
    const scraper = await tempScraper([
        { id: '1', observed: 'old text', latitude: 47.5, longitude: -122.3 }
    ]);

    await scraper.saveSightingsData(
        [{ id: '1', observed: 'old text', season: 'Fall' }, { id: '2', season: 'Winter' }],
        { overwrite: true }
    );

    const saved = await scraper.db.load();
    const refreshed = saved.find(r => r.id === '1');

    assert.equal(saved.length, 2);
    assert.equal(refreshed.season, 'Fall', 'existing report must pick up the new field');
    assert.equal(refreshed.latitude, 47.5, 'and keep its coordinates');
});

test('loadSightingsData returns an empty array before the first scrape', async () => {
    const scraper = await tempScraper();
    assert.deepEqual(await scraper.loadSightingsData(), []);
});

test('failed report ids are recorded to disk instead of vanishing', async () => {
    const scraper = await tempScraper();
    await fs.mkdir(scraper.logsDir, { recursive: true });

    scraper.failedReports = [
        { id: '123', state: 'wa', county: 'King', error: 'timeout' },
        { id: '456', state: 'wa', county: 'King', error: 'HTTP 500' }
    ];

    const file = await scraper.saveFailedReports('full_scrape');
    assert.ok(file);

    const written = JSON.parse(await fs.readFile(file, 'utf8'));
    assert.equal(written.length, 2);
    assert.equal(written[0].id, '123');
});

test('no failure file is written when nothing failed', async () => {
    const scraper = await tempScraper();
    assert.equal(await scraper.saveFailedReports('full_scrape'), null);
});

test('getReportDetails throws on an unparseable page rather than returning null', async () => {
    const scraper = await tempScraper();
    scraper.makeRequest = async () => '<html><body>Not a report</body></html>';

    await assert.rejects(() => scraper.getReportDetails('123'), /No report content/);
});

test('getReportDetails propagates a fetch failure', async () => {
    const scraper = await tempScraper();
    scraper.makeRequest = async () => { throw new Error('ETIMEDOUT'); };

    await assert.rejects(() => scraper.getReportDetails('123'), /ETIMEDOUT/);
});

test('getReportDetails attaches the source url to a parsed report', async () => {
    const scraper = await tempScraper();
    const html = await fs.readFile(
        path.join(__dirname, 'fixtures', 'report-1261.html'), 'utf8'
    );
    scraper.makeRequest = async () => html;

    const report = await scraper.getReportDetails('1261');
    assert.equal(report.id, '1261');
    assert.equal(report.season, 'Fall');
    assert.match(report.url, /show_report\.asp\?id=1261$/);
});

test('the scraper routes requests through a bounded queue', async () => {
    const scraper = new BFROScraper({ maxConcurrent: 2, delay: 0 });

    let inFlight = 0;
    let peak = 0;

    scraper.client = {
        get: async () => {
            inFlight++;
            peak = Math.max(peak, inFlight);
            await new Promise(r => setTimeout(r, 5));
            inFlight--;
            return { data: 'ok' };
        }
    };

    await Promise.all(
        Array.from({ length: 12 }, (_, i) => scraper.makeRequest(`http://example.test/${i}`))
    );

    assert.ok(peak <= 2, `peak concurrency ${peak} exceeded maxConcurrent 2`);
});

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const { parseReportHtml, extractYear } = require('../lib/report-parser');

function fixture(id) {
    return fs.readFileSync(path.join(__dirname, 'fixtures', `report-${id}.html`), 'utf8');
}

test('parses the labelled fields of a real report', () => {
    const report = parseReportHtml(fixture(1261), 1261);

    assert.equal(report.reportNumber, '1261');
    assert.equal(report.classification, 'Class A');
    assert.equal(report.season, 'Fall');
    assert.equal(report.state, 'Alaska');
    assert.equal(report.county, 'Valdez-Chitina-Whittier County');
    assert.equal(report.locationDetails, 'East side of Prince William Sound');
    assert.match(report.observed, /^Ed L\. was salmon fishing/);
});

// The previous regex parser used `[^A-Z]*?`, which could not match a value
// starting with a capital letter. season was empty in all 5,202 stored reports.
test('extracts capitalised values that the old regex parser dropped', () => {
    for (const id of [1261, 8792, 13038]) {
        const report = parseReportHtml(fixture(id), id);
        assert.ok(report.season, `report ${id} should have a season`);
        assert.ok(report.state, `report ${id} should have a state`);
        assert.ok(report.county, `report ${id} should have a county`);
    }
});

test('keeps free-text YEAR values instead of requiring four digits', () => {
    const report = parseReportHtml(fixture(1261), 1261);
    assert.equal(report.year, "Early 1990's");
    assert.equal(extractYear(report.year), 1990);
});

test('separates the follow-up investigation from TIME AND CONDITIONS', () => {
    const report = parseReportHtml(fixture(1261), 1261);

    assert.equal(report.timeAndConditions, "Early Fall, in the early 1990's.");
    assert.ok(report.followUpInvestigation);
    assert.match(report.followUpInvestigation, /commercial fisherman/);
    // The old parser appended the follow-up text onto timeAndConditions.
    assert.ok(!report.timeAndConditions.includes('commercial fisherman'));
});

test('captures optional fields when present and omits them when absent', () => {
    const sparse = parseReportHtml(fixture(1261), 1261);
    const full = parseReportHtml(fixture(8792), 8792);

    assert.equal(sparse.nearestTown, undefined);
    assert.equal(sparse.environment, undefined);

    assert.equal(full.nearestTown, 'Anchorage');
    assert.equal(full.nearestRoad, 'Dowling');
    assert.equal(full.month, 'December');
    assert.ok(full.environment);
});

test('parses submitter and submission date', () => {
    const report = parseReportHtml(fixture(1261), 1261);
    assert.equal(report.submittedBy, 'Henner Fahrenbach');
    assert.equal(report.submissionDate, 'Wednesday, January 1, 1997');
});

test('reads Class B as well as Class A', () => {
    assert.equal(parseReportHtml(fixture(8792), 8792).classification, 'Class B');
    assert.equal(parseReportHtml(fixture(13038), 13038).classification, 'Class A');
});

// The old parser stripped everything after any run of capitals + colon, so a
// witness writing "NOTE:" lost the remainder of their account.
test('does not truncate narrative text at an embedded capitalised label', () => {
    const html = `
        <span class=reportheader>Report # 99</span>
        <span class=reportclassification>(Class A)</span>
        <p><span class=field>OBSERVED:</span> I saw something. NOTE: it was very tall. THE END.</p>
    `;
    const report = parseReportHtml(html, 99);
    assert.equal(report.observed, 'I saw something. NOTE: it was very tall. THE END.');
});

test('drops placeholder values rather than storing them', () => {
    const html = `
        <span class=reportheader>Report # 100</span>
        <p><span class=field>NEAREST TOWN:</span> Unknown</p>
        <p><span class=field>NEAREST ROAD:</span> N/A</p>
        <p><span class=field>OBSERVED:</span> Something happened.</p>
    `;
    const report = parseReportHtml(html, 100);
    assert.equal(report.nearestTown, undefined);
    assert.equal(report.nearestRoad, undefined);
    assert.equal(report.observed, 'Something happened.');
});

test('preserves unrecognised labels instead of discarding them', () => {
    const html = `
        <span class=reportheader>Report # 101</span>
        <p><span class=field>OBSERVED:</span> Something.</p>
        <p><span class=field>NEW BFRO FIELD:</span> a value</p>
    `;
    const report = parseReportHtml(html, 101);
    assert.equal(report.additionalFields['NEW BFRO FIELD'], 'a value');
});

test('returns null for a page that is not a report', () => {
    assert.equal(parseReportHtml('<html><body>Not found</body></html>', 1), null);
});

test('extractYear handles the free-text values BFRO actually uses', () => {
    assert.equal(extractYear('2003'), 2003);
    assert.equal(extractYear("Early 1990's"), 1990);
    assert.equal(extractYear('1997 or 1998'), 1997);
    assert.equal(extractYear('Summer of 1985'), 1985);
    assert.equal(extractYear(''), null);
    assert.equal(extractYear(null), null);
    assert.equal(extractYear('sometime long ago'), null);
});

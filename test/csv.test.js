const test = require('node:test');
const assert = require('node:assert');

const { encodeField, toCsv } = require('../lib/csv');

test('wraps every field in quotes', () => {
    assert.equal(encodeField('plain'), '"plain"');
    assert.equal(encodeField(42), '"42"');
});

// The old writer quoted all 22 columns but escaped embedded quotes in only
// four, so one `"` in any other column corrupted the file from that row on.
test('escapes embedded quotes in every field', () => {
    assert.equal(encodeField('say "hi"'), '"say ""hi"""');
});

test('renders null and undefined as empty fields', () => {
    assert.equal(encodeField(null), '""');
    assert.equal(encodeField(undefined), '""');
});

test('preserves commas and newlines inside a quoted field', () => {
    assert.equal(encodeField('a, b'), '"a, b"');
    assert.equal(encodeField('line1\nline2'), '"line1\nline2"');
});

test('a quote in any column survives a round trip', () => {
    const csv = toCsv(
        ['town', 'note'],
        [['Coeur d\'Alene', 'he said "big"'], ['Forks', 'plain']]
    );

    const lines = csv.split('\n');
    assert.equal(lines[0], '"town","note"');
    assert.equal(lines[1], '"Coeur d\'Alene","he said ""big"""');
    assert.equal(lines[2], '"Forks","plain"');

    // Every line must have balanced quotes.
    for (const line of lines) {
        assert.equal((line.match(/"/g) || []).length % 2, 0, `unbalanced quotes: ${line}`);
    }
});

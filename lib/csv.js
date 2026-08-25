/**
 * RFC 4180 field encoding. The previous implementation wrapped every field in
 * quotes but escaped embedded quotes in only four of them, so a single `"` in
 * any other column corrupted the file from that row on.
 */
function encodeField(value) {
    if (value === null || value === undefined) return '""';
    return `"${String(value).replace(/"/g, '""')}"`;
}

function encodeRow(cells) {
    return cells.map(encodeField).join(',');
}

function toCsv(headers, rows) {
    return [encodeRow(headers), ...rows.map(encodeRow)].join('\n');
}

module.exports = { encodeField, encodeRow, toCsv };

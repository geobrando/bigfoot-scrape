// Every field the geocoder writes onto a report. Kept in one place because
// three separate call sites need to agree on it: the re-geocode path, the
// `clear` command, and the cache-restore script. A field missing from this list
// survives a "clear" and silently poisons the next run.
const GEOCODING_FIELDS = [
    'latitude',
    'longitude',
    'confidence',
    'service',
    'geocoded',
    'formatted_address',
    'geocoded_at',
    'accuracy',
    'geocoded_query',
    'geocode_failed',
    'place_id',
    'restored_from_cache'
];

/** A report counts as geocoded only with usable coordinates and no recorded failure. */
function isGeocoded(report) {
    return Boolean(report.latitude && report.longitude && !report.geocode_failed);
}

function hasAnyGeocodingData(report) {
    return GEOCODING_FIELDS.some(field => report[field] !== undefined);
}

/** Returns a copy with every geocoding field removed; does not mutate `report`. */
function clearGeocodingFields(report) {
    const cleared = { ...report };
    for (const field of GEOCODING_FIELDS) {
        delete cleared[field];
    }
    return cleared;
}

module.exports = {
    GEOCODING_FIELDS,
    isGeocoded,
    hasAnyGeocodingData,
    clearGeocodingFields
};

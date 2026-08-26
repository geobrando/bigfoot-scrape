const crypto = require('crypto');

// Expanded because geocoders resolve full road types far more reliably than
// abbreviations. Only applied at the end of a name ("Old Mill Rd", not "Rd 5").
const ROAD_TYPE_EXPANSIONS = {
    Rd: 'Road',
    St: 'Street',
    Ave: 'Avenue',
    Blvd: 'Boulevard',
    Dr: 'Drive',
    Ln: 'Lane',
    Ct: 'Court',
    Pl: 'Place',
    Hwy: 'Highway',
    Pkwy: 'Parkway'
};

const ROAD_TYPE_PRESENT = /\b(road|street|avenue|boulevard|drive|lane|court|place|highway|parkway|way|circle|trail)\b/i;
const ROUTE_DESIGNATOR = /^(I-|US-|SR-|CR-)/i;

function formatRoadReference(roadName) {
    if (!roadName || typeof roadName !== 'string') return null;

    let formatted = roadName.trim();
    if (formatted.length === 0) return null;

    for (const [abbreviation, expansion] of Object.entries(ROAD_TYPE_EXPANSIONS)) {
        // Trailing form: "Old Mill Rd" -> "Old Mill Road".
        const trailing = new RegExp(`\\b${abbreviation}\\.?$`, 'i');
        if (trailing.test(formatted)) {
            formatted = formatted.replace(trailing, expansion);
            break;
        }

        // Leading form, but only before a route number: "Hwy 101" -> "Highway 101".
        // Requiring the number keeps "St Helens" from becoming "Street Helens".
        const leadingRoute = new RegExp(`^${abbreviation}\\.?\\s+(?=\\d)`, 'i');
        if (leadingRoute.test(formatted)) {
            formatted = formatted.replace(leadingRoute, `${expansion} `);
            break;
        }
    }

    // A bare name like "Old Mill" geocodes better as "Old Mill Road", but route
    // numbers and designators must be left alone.
    if (!ROAD_TYPE_PRESENT.test(formatted) &&
        !/^\d+$/.test(formatted) &&
        !ROUTE_DESIGNATOR.test(formatted)) {
        formatted += ' Road';
    }

    return formatted;
}

/**
 * The most specific query for a report. This is the cache key input, so any
 * change here invalidates every cached geocoding result.
 */
function buildLocationQuery(report) {
    const parts = [];

    if (report.locationDetails) parts.push(report.locationDetails);

    const road = formatRoadReference(report.nearestRoad);
    if (road) parts.push(road);

    if (report.nearestTown) parts.push(report.nearestTown);
    if (report.countyName) parts.push(`${report.countyName} County`);
    if (report.stateName) parts.push(report.stateName);

    parts.push('USA');

    return parts.join(', ');
}

// Road-first variants, tried before falling back to coarser geography.
function createRoadFocusedQueries(report) {
    const road = formatRoadReference(report.nearestRoad);
    if (!road) return [];

    const queries = [];
    if (report.nearestTown && report.stateName) {
        queries.push(`${road}, ${report.nearestTown}, ${report.stateName}, USA`);
    }
    if (report.stateName && road.length > 8) {
        queries.push(`${road}, ${report.stateName}, USA`);
    }
    return queries;
}

// Progressively coarser queries, most specific first.
function createFallbackQueries(report) {
    const queries = [];
    const road = formatRoadReference(report.nearestRoad);

    if (report.nearestTown && report.countyName && report.stateName) {
        if (road) {
            queries.push(`${road}, ${report.nearestTown}, ${report.countyName} County, ${report.stateName}, USA`);
        }
        queries.push(`${report.nearestTown}, ${report.countyName} County, ${report.stateName}, USA`);
    }

    if (road && road.length > 5 && report.countyName && report.stateName) {
        queries.push(`${road}, ${report.countyName} County, ${report.stateName}, USA`);
    }

    if (report.countyName && report.stateName) {
        queries.push(`${report.countyName} County, ${report.stateName}, USA`);
    }

    if (report.stateName) {
        queries.push(`${report.stateName}, USA`);
    }

    return queries;
}

function generateQueryHash(query) {
    return crypto.createHash('sha256')
        .update(query.toLowerCase().trim())
        .digest('hex')
        .substring(0, 16);
}

module.exports = {
    formatRoadReference,
    buildLocationQuery,
    createRoadFocusedQueries,
    createFallbackQueries,
    generateQueryHash
};

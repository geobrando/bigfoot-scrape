const cheerio = require('cheerio');

// BFRO report pages mark every data field up as
//   <p><span class="field">LABEL:</span> value</p>
// so the labels are read off the markup rather than guessed at. Anything not in
// this map is still captured (see parseReportHtml) but lands under its raw label.
const FIELD_LABELS = {
    'YEAR': 'year',
    'SEASON': 'season',
    'MONTH': 'month',
    'DATE': 'date',
    'STATE': 'state',
    'COUNTY': 'county',
    'LOCATION DETAILS': 'locationDetails',
    'NEAREST TOWN': 'nearestTown',
    'NEAREST ROAD': 'nearestRoad',
    'OBSERVED': 'observed',
    'ALSO NOTICED': 'alsoNoticed',
    'OTHER WITNESSES': 'otherWitnesses',
    'OTHER STORIES': 'otherStories',
    'TIME AND CONDITIONS': 'timeAndConditions',
    'ENVIRONMENT': 'environment'
};

const PLACEHOLDER_VALUES = new Set(['', 'unknown', 'n/a', 'na', 'none', '-']);

function normalizeWhitespace(text) {
    return text.replace(/ /g, ' ').replace(/\s+/g, ' ').trim();
}

function isPlaceholder(value) {
    return PLACEHOLDER_VALUES.has(value.toLowerCase());
}

// Value text is everything in the <p> except the label span itself.
function valueForFieldSpan($, span) {
    const paragraph = $(span).parent();
    const clone = paragraph.clone();
    clone.find('span.field').remove();
    return normalizeWhitespace(clone.text());
}

// BFRO appends investigator commentary after the fields, outside the <p> run:
//   <p>Follow-up investigation report by BFRO Investigator ...:</p>
//   <blockquote>...</blockquote>
function extractFollowUp($) {
    const heading = $('p').filter((i, el) =>
        /Follow-up investigation report by/i.test($(el).text())
    ).first();

    if (heading.length === 0) return null;

    const body = heading.nextAll('blockquote').first();
    const text = normalizeWhitespace(body.length > 0 ? body.text() : '');
    return text.length > 0 ? text : null;
}

/**
 * Parse a BFRO report page into a flat report object.
 *
 * Returns null only when the page carries no recognisable report at all, so a
 * caller can tell "not a report" apart from "a report we failed to read".
 */
function parseReportHtml(html, reportId) {
    const $ = cheerio.load(html);
    const report = {};

    const headerText = normalizeWhitespace($('span.reportheader').first().text());
    const headerMatch = headerText.match(/Report\s*#\s*(\d+)/i);
    if (headerMatch) {
        report.reportNumber = headerMatch[1];
    }

    const classificationText = normalizeWhitespace($('span.reportclassification').first().text());
    const classificationMatch = classificationText.match(/Class\s*([A-C])/i);
    if (classificationMatch) {
        report.classification = `Class ${classificationMatch[1].toUpperCase()}`;
    }

    // The submitted-by line and the report title are also span.field, but with
    // no trailing colon. They appear in that order, before the labelled fields.
    const unlabelled = [];

    $('span.field').each((i, span) => {
        const label = normalizeWhitespace($(span).text());

        if (!label.endsWith(':')) {
            unlabelled.push(label);
            return;
        }

        const rawLabel = label.slice(0, -1).trim().toUpperCase();
        const key = FIELD_LABELS[rawLabel];
        const value = valueForFieldSpan($, span);

        if (isPlaceholder(value)) return;

        if (key) {
            report[key] = value;
        } else {
            // Unrecognised label: keep the data rather than silently dropping it.
            report.additionalFields = report.additionalFields || {};
            report.additionalFields[rawLabel] = value;
        }
    });

    const submitted = unlabelled.find(text => /^Submitted\s+by\s/i.test(text));
    if (submitted) {
        const submittedMatch = submitted.match(/^Submitted\s+by\s+(.*?)\s+on\s+(.*?)\.?$/i);
        if (submittedMatch) {
            report.submittedBy = submittedMatch[1].trim();
            report.submissionDate = submittedMatch[2].trim();
        }
    }

    const title = unlabelled.find(text => text !== submitted && text.length > 0);
    if (title) {
        report.reportTitle = title;
    }

    const followUp = extractFollowUp($);
    if (followUp) {
        report.followUpInvestigation = followUp;
    }

    // A page with neither a report number nor any narrative field is not a report.
    if (!report.reportNumber && !report.observed && !report.reportTitle) {
        return null;
    }

    if (reportId !== undefined && reportId !== null) {
        report.id = String(reportId);
        if (!report.reportNumber) {
            report.reportNumber = String(reportId);
        }
    }

    return report;
}

/**
 * Pull a 4-digit year out of BFRO's free-text YEAR field.
 * Values like "Early 1990's" or "1997 or 1998" are common, so this is lossy on
 * purpose; the original string stays available on `report.year`.
 */
function extractYear(yearText) {
    if (!yearText) return null;
    const match = String(yearText).match(/\b(1[6-9]\d{2}|20\d{2})\b/);
    return match ? parseInt(match[1], 10) : null;
}

module.exports = {
    parseReportHtml,
    extractYear,
    normalizeWhitespace,
    FIELD_LABELS
};

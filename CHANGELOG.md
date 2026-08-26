# Changelog

All notable changes to this project are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Because this is a data tool rather than a library, "breaking" covers three
surfaces: the CLI (command and flag behaviour), the exported file formats
(CSV columns, GeoJSON properties), and the shape of records in
`bfro_sightings.json`. A change that silently alters what lands in the
database is treated as breaking even when no signature changes.

## [Unreleased]

## [2.0.0] - 2026-08-25

A correctness and safety pass over the whole codebase. Several commands could
destroy data, the geocoder shipped as a stub that fabricated coordinates, and
the report parser silently dropped fields. Existing databases keep working, but
a full re-scrape is needed to recover the fields the old parser missed.

### Removed

- **`bfro-geocoder.js` no longer returns fabricated coordinates.** The shipped
  implementation was a stub whose `geocodeReports()` ignored its input and
  returned `Math.random()` latitudes and longitudes with a fixed `0.5`
  confidence. Running `geocode` overwrote the database with invented points.
- `BFROScraper.scrapeState()` and `BFROScraper.saveReports()`, both unused.
- The `timeOfDay` CSV column and GeoJSON property. No scraper ever populated
  them; every value was empty.
- The `clear_execution.log` marker file the `clear` command wrote on each run.
- `styles/` (installed by `vale sync`) and Windows `:Zone.Identifier` files are
  no longer tracked in git.

### Fixed

- **`test` no longer destroys the database.** It scraped roughly six Alaska
  reports and wrote them straight over `bfro_sightings.json` with no backup,
  replacing the full dataset. It is now a dry run; pass `--persist` to save.
- **A full scrape now refreshes existing reports.** It merged without
  overwriting, so a re-scrape added new reports but left existing ones
  untouched — re-scraping to pick up a parser fix did nothing.
- **Report parsing rewritten against BFRO's markup.** The parser flattened each
  page to text and ran per-field regexes over it. The pattern `[^A-Z]*?` could
  not match a value beginning with a capital letter, so `season` was absent from
  all 5,202 stored reports and `date` from 53% of them. Parsing now reads
  `<span class="field">` labels off the DOM.
- **Narratives are no longer truncated.** A cleanup step cut every field at the
  first run of capitals followed by a colon, so a witness writing "NOTE:" lost
  the rest of their account.
- **CSV encoding is RFC 4180 throughout.** All columns were wrapped in quotes but
  only four escaped embedded quotes, so a single `"` in any other column
  corrupted the file from that row on.
- **`maxConcurrent` is now enforced.** The queue incremented its in-flight
  counter after an `await`, so the concurrency check read a stale value; a
  separate `Promise.all` batch of 5 compounded it.
- **State validation now runs.** `isValidStateLocation` existed but
  `geocodeLocation` never passed `expectedState` through, leaving it dead code.
- **Quota protection now exists.** `--no-quota-protection`,
  `--max-fallback-queries` and the `dailyUsage` written into tracking all
  referred to fields no implementation defined.
- **`restore-geocoding-from-cache.js` checks the whole query ladder.** It
  consulted only the primary query, but the geocoder caches each rung of its
  escalation separately, so most entries are for fallback queries. Recoverable
  reports rose from 159 to 2,771 against the same cache.
- **`status` counts the database** instead of trusting `scrape_tracking.json`,
  which reported 0 sightings for a 5,202-report database when tracking was
  missing.
- **An explicit `--delay=0` is honoured.** Three constructors used `||`, turning
  it into the 2000 ms default.
- `formatRoadReference` expands a leading abbreviation before a route number,
  so `"Hwy 101"` becomes `"Highway 101"` as documented rather than
  `"Hwy 101 Road"`. `"St Helens"` is left alone rather than becoming
  `"Street Helens"`.
- The `process` summary printed `Total reports: undefined`.

### Added

- **Test suite**: 88 tests on Node's built-in `node:test`, no new dependency.
  No test performs network I/O — scraping runs against saved HTML fixtures and
  the geocoder tests stub `axios.get`, so the suite never contacts a paid API.
  `npm test` runs these instead of a live scrape.
- **`lib/`**, extracted so multiple call sites cannot drift apart:
  `report-parser`, `location-query` (query building **and** cache keys),
  `geocoding-fields`, `database`, `request-queue`, `csv`.
- **Database safety.** `SightingsDatabase` backs up before every write, refuses
  to replace the database with less than 90% of its report count without
  `allowShrink`, throws on a corrupt file rather than reporting it empty, and
  merges by report id so re-scraping cannot duplicate or clobber geocoding.
- **Checkpointing.** A full scrape saves after each state; it previously buffered
  2–4 hours of work in memory and saved once at the end.
- **Failure accounting.** Report ids that cannot be fetched or parsed are written
  to `bfro_data/logs/failed_reports_*.json` rather than being dropped as nulls.
- New report fields recovered by the parser: `season`, `month`, `submittedBy`,
  and `followUpInvestigation` (previously appended into `timeAndConditions`).
  Unrecognised BFRO labels are kept under `additionalFields` instead of dropped.
- `test` prints a field-coverage table, so a parsing regression is visible
  immediately rather than after a full scrape.
- The geocoder writes its cache through a temp file and rename, so an
  interrupted run cannot truncate it; a corrupt cache no longer aborts the run.

### Changed

- **CLI**: `test` is a dry run by default (`--persist` to write).
- **CSV columns**: `timeOfDay` replaced by `month`; `nearestRoad`,
  `geocodingService` and `submittedBy` added. `year` now comes from the report's
  `YEAR` field, handling free text like `"Early 1990's"`, rather than being
  re-derived from `date`.
- **GeoJSON properties**: `timeOfDay` removed, `month` and `nearestRoad` added;
  `title` sourced from `reportTitle`.
- **Report schema**: `title` (which carried a
  `"(Show Printer-friendly Version)"` suffix) replaced by `reportTitle`. `year`
  is a string, since BFRO stores free text there.
- **`BFROScraper.getReportDetails()`** throws on a fetch or parse failure instead
  of returning `null`, which was indistinguishable from "no such report".
- **`BFROScraper.performFullScrape()`** returns
  `{ scraped, total, failed }` instead of an array of sightings.
- **`BFROGeocoder`** accepts a `logger` option; output no longer goes straight to
  `console`. An unknown service name throws rather than silently misbehaving, and
  a service with no API key is dropped rather than called unauthenticated.
- The `geocode` path no longer prints API key prefixes on every run.

### Security

- API key material is never logged. The previous `geocode` path printed
  truncated keys from three separate debug blocks, and the geocoder constructor
  dumped its entire options object — keys included — to stdout.

### Migration from 1.x

1. `npm test` — confirms the install (no network, no keys required).
2. `node bfro-manager.js status` — reports the true database count.
3. `node bfro-manager.js full` — re-scrape to recover `season`, `month` and the
   other fields the old parser dropped. Existing coordinates are preserved, and
   the run checkpoints per state, so it is safe to interrupt.
4. `node bfro-manager.js process` — regenerate CSV and GeoJSON with the new
   columns.

Consumers reading the CSV or GeoJSON should expect the column changes listed
under *Changed*.

## [1.0.0]

Initial version.

[Unreleased]: https://github.com/geobrando/bigfoot-scrape/compare/v2.0.0...HEAD
[2.0.0]: https://github.com/geobrando/bigfoot-scrape/compare/v1.0.0...v2.0.0
[1.0.0]: https://github.com/geobrando/bigfoot-scrape/releases/tag/v1.0.0

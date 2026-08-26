# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Node.js CLI (CommonJS, no build step) that scrapes Bigfoot sighting reports from bfro.net, geocodes their free-text location descriptions through a multi-service fallback chain, and exports CSV/GeoJSON.

## Commands

```bash
npm install
npm test                                  # 88 tests, no network, ~0.5s
npm run test:watch
node --test test/report-parser.test.js    # single file

node bfro-manager.js help                 # authoritative flag list (main() in bfro-manager.js)
node bfro-manager.js status               # DB + geocoding stats
node bfro-manager.js analyze              # per-service usage/cost breakdown
node bfro-manager.js test                 # dry-run Alaska scrape against the live site
node bfro-manager.js test --persist       # ...and merge the results
node bfro-manager.js full                 # full scrape, 2-4 hours, checkpoints per state
node bfro-manager.js update               # incremental scrape
node bfro-manager.js geocode --test       # 10 reports only
node bfro-manager.js process              # regenerate CSV + GeoJSON
node bfro-manager.js clear --force        # strip geocoding fields (backs up first)

node restore-geocoding-from-cache.js --dry-run   # preview cache recovery
vale docs/ Readme.md                              # markdown lint (Vale not installed here)
```

### Network and cost safety

`test`, `full`, `update` and `geocode` hit live third-party services; `geocode` spends money. Prefer `test` / `geocode --test` / `--service=nominatim` when verifying changes. `geocodeReports` refuses batches over 100 reports without `--force` — leave that guard in place.

`npm test` is safe: fixtures for scraping, stubbed `axios.get` for geocoding. No test performs network I/O.

## Architecture

CLI (`bfro-manager.js`) orchestrates three services, all built on `lib/`.

- **`bfro-manager.js`** — `BFROManager` + `main()`. `main()` parses `--key=value` argv by hand, then switches on the command.
- **`bfro-scraper.js`** — HTTP, cheerio navigation of the state→county→report hierarchy, tracking, session logging.
- **`bfro-geocoder.js`** — the fallback chain, validation, caching, quota accounting.
- **`bfro-data-manager.js`** — pure transform: JSON → CSV + GeoJSON + a 100-point quality score.

### `lib/` — extracted because multiple call sites must agree

| Module | Owns |
|---|---|
| `report-parser.js` | BFRO HTML → report object |
| `location-query.js` | Query building **and cache keys** |
| `geocoding-fields.js` | The field list geocoding writes |
| `database.js` | Every write to `bfro_sightings.json` |
| `request-queue.js` | Concurrency + rate limiting + retries |
| `csv.js` | RFC 4180 encoding |

### The database is a single JSON file, and only `lib/database.js` writes it

`bfro_data/bfro_sightings.json` (~5,200 reports) is the source of truth. `SightingsDatabase` backs up before every write, **refuses to replace the database with less than 90% of its report count** unless `allowShrink` is passed, and throws on a corrupt file rather than reporting it empty. Scrapes call `merge()`, which keys on report id — so re-scraping cannot duplicate reports and cannot clobber coordinates the scraper doesn't produce.

If you add a write path, go through `SightingsDatabase`. Direct `fs.writeFile` to that path is how the `test` command used to destroy the dataset.

`bfro_data/` is gitignored — a fresh clone has no data.

### Parsing depends on BFRO's `span.field` markup

Report pages mark up every field as `<p><span class="field">LABEL:</span> value</p>`. `parseReportHtml` reads the labels off the markup; `FIELD_LABELS` maps them to camelCase keys, and unrecognised labels are kept under `additionalFields` rather than dropped.

If BFRO changes that markup, this is what breaks. The fixtures in `test/fixtures/` are real saved pages — refresh them and the tests tell you what moved.

### Geocoding escalation and the cache

`geocodeLocation` walks progressively coarser queries: `buildLocationQuery` → `createRoadFocusedQueries` → `createFallbackQueries` (down to `State, USA`), capped by `maxFallbackQueries`. Each query runs through `tryServiceWithFallbacks` (primary, accepted at confidence > 0.5, else the fallback chain).

**Every rung is cached under its own key**, `sha256(query.toLowerCase().trim()).slice(0,16)`, and misses are cached as `null`. Two consequences:

- Most cache entries are for *fallback* queries, not the primary one. Anything reading the cache must walk the same ladder — that's why `restore-geocoding-from-cache.js` recovers 2,771 reports where checking only the primary recovered 159.
- **Changing query construction invalidates the entire cache.** `test/location-query.test.js` pins the format so that change has to be deliberate. Say so explicitly if you make it.

### Validation is textual, not geometric

`state-bounding-boxes.csv` is in the repo but **no code reads it**. Real validation is a US coordinate box plus a substring test of the report's `stateName` against the service's `formatted_address`. Don't describe it as boundary-box validation.

## Conventions worth keeping

- **`??` not `||` for numeric options.** `delay: 0` silently became 2000 in three separate constructors. All fixed; don't reintroduce it.
- **Failures are recorded, not swallowed.** `getReportDetails` throws; callers collect ids into `failedReports` and write them to `bfro_data/logs/failed_reports_*.json`.
- **The geocoder logs through an injectable `this.log`**, so tests can silence it — the `node:test` IPC channel cannot cope with its per-report output volume.
- Never log API key material, not even truncated. The old `geocode` path printed key prefixes on every run.

## Versioning and CHANGELOG

Semantic versioning, tracked in `CHANGELOG.md` ([Keep a Changelog](https://keepachangelog.com/) format). Current: **2.0.0**.

This is a data tool, not a library, so "breaking" covers three surfaces:

1. **CLI** — command or flag behaviour (e.g. `test` no longer writing by default).
2. **Export formats** — CSV columns, GeoJSON properties.
3. **Record shape** in `bfro_sightings.json`.

A change that silently alters what lands in the database is breaking even when no signature changes. Renaming a CSV column is a major bump; adding one is minor.

Every user-visible change goes under `## [Unreleased]` in `CHANGELOG.md` as part of the same commit. On release: move the entries under a version heading with the date, bump `package.json`, tag `vX.Y.Z`.

## Docs

`Readme.md` and `docs/` were rewritten to match the code. Performance percentages that could not be reproduced from anything in the repo were removed rather than restated — if you're tempted to re-add accuracy numbers, generate them from a script that lives here.

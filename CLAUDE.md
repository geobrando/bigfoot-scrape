# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Node.js CLI (CommonJS, no build step, no test framework) that scrapes Bigfoot sighting reports from bfro.net, geocodes their free-text location descriptions through a multi-service fallback chain, and exports CSV/GeoJSON.

## ⚠️ Read this before touching geocoding

`bfro-geocoder.js` — the file `bfro-manager.js` actually requires — **is a stub**. Its `geocodeReports()` ignores every report and returns `47 + Math.random()` / `-120 + Math.random()` coordinates with a hardcoded `confidence: 0.5`. Running `node bfro-manager.js geocode` today will silently overwrite the real database with fabricated points.

The working ~660-line implementation is in `bfro-geocoder-backup.js` (untracked, not in git). Any real geocoding work means restoring/merging that file into `bfro-geocoder.js` first. Read the backup, not the stub, to understand geocoding behavior.

## Commands

```bash
npm install

node bfro-manager.js help                 # authoritative flag list (main() in bfro-manager.js)
node bfro-manager.js test                 # == npm test: scrapes a few Alaska reports from the LIVE site
node bfro-manager.js status               # DB + geocoding stats
node bfro-manager.js analyze              # per-service usage/cost breakdown of existing coords
node bfro-manager.js full                 # full scrape, 2-4 hours, hits bfro.net ~5000+ times
node bfro-manager.js update               # incremental scrape
node bfro-manager.js geocode --test       # 10 reports only — ALWAYS use this before a real run
node bfro-manager.js process              # regenerate CSV + GeoJSON from the JSON DB
node bfro-manager.js clear --force        # strip all geocoding fields (backs up first)
```

There are no unit tests. `npm test` is a live-network scrape. `test-env.js`, `test-clear.js`, and `debug-clear.js` are untracked ad-hoc probe scripts, not a suite.

Markdown docs are linted with Vale (`.vale.ini`, Google style package in `styles/`): `vale docs/ Readme.md`. Vale is not installed in this environment.

### Network and cost safety

Every scrape and geocode command hits live third-party services and paid APIs. Prefer `test` / `--test` / `--service=nominatim` when verifying changes. `geocodeReports` refuses batches over 100 reports unless `--force` is passed — leave that guard in place.

## Architecture

Four modules, orchestrated by the CLI; each is a plain class exported via `module.exports`.

- **`bfro-manager.js`** — `BFROManager` + `main()`. `main()` does its own `--key=value` argv parsing, then a `switch` on the command. Scraping commands delegate straight to `manager.scraper.*`; geocoding and processing live as methods on the manager.
- **`bfro-scraper.js`** — `BFROScraper`. Owns HTTP (a hand-rolled global request queue with `maxConcurrent`/`delay`), all cheerio parsing, tracking state, and session logging.
- **`bfro-geocoder.js`** — `BFROGeocoder`. See the warning above.
- **`bfro-data-manager.js`** — `BFRODataManager`. Pure transform: JSON → CSV + GeoJSON + a 100-point data-quality score per sighting.

### The database is a single mutable JSON file

`bfro_data/bfro_sightings.json` (~5,200 reports) is the one source of truth. Scrape, geocode, and clear all read it, mutate it in memory, and rewrite it whole. Each destructive step first copies it to a timestamped `bfro_sightings_backup_*.json` sibling. `bfro_data/` is gitignored, so this state exists only on the local machine — never assume a fresh clone has data.

Geocoding fields are merged flat onto each report (`latitude`, `longitude`, `confidence`, `service`, `geocoded`, `geocoded_at`, `formatted_address`, `accuracy`, `geocode_failed`), not nested. "Needs geocoding" is defined as `!(r.latitude && r.longitude && !r.geocode_failed)`, and `--force-regeocode` works by `delete`-ing exactly that field set — keep the two lists in sync when adding a field.

### Scrape hierarchy

`getStates()` (`/gdb/`) → `getCounties(stateCode)` (`GDB/state_listing.asp`) → `getReportIds(state, county)` (`GDB/show_county_reports.asp`) → `getReportDetails(id)` (`GDB/show_report.asp?id=`). Field extraction in `getReportDetails` is a table of regexes against the report HTML — that's the fragile part when BFRO changes markup.

`scrape_tracking.json` holds `scrapedReports` as a `Set` in memory but serializes it as an array; `initializeTracking`/`saveTracking` handle the conversion. Incremental update diffs against that set. The file may be absent — the code treats that as "starting fresh".

### Geocoding pipeline (as implemented in the backup)

`geocodeLocation(report)` escalates through progressively coarser queries, and every distinct query string is cached independently:

1. `buildLocationQuery` — `locationDetails, formatRoadReference(nearestRoad), nearestTown, countyName County, stateName, USA`
2. `createRoadFocusedQueries` — road + town/state, drops county
3. `createFallbackQueries` — down to `County, State, USA` then `State, USA`

Each query goes through `tryServiceWithFallbacks`: primary service, accepted immediately if `confidence > 0.5`, otherwise walk `fallbackServices` in order. Default chain is OpenCage → Google → Nominatim.

`formatRoadReference` expands abbreviations (`Hwy` → `Highway`) and appends `Road` to bare names, which measurably changes geocoding hit rates — don't "simplify" it away.

### Cache

`bfro_data/cache/geocoding_cache.json`, keyed by `sha256(query.toLowerCase().trim()).slice(0,16)`. Nulls are cached too, so failures aren't retried. **`restore-geocoding-from-cache.js` reimplements `buildLocationQuery` and the hash inline** — changing either in the geocoder silently invalidates that script and the whole existing cache. If you change query construction, say so explicitly.

## Docs are aspirational — verify before trusting

`Readme.md` and `docs/architecture.md` describe features that do not exist in the code:

- **Bounding-box state validation.** `state-bounding-boxes.csv` is referenced by no JavaScript file. Real validation is `isValidStateLocation`, a substring match of the state name against `formatted_address` — and `geocodeLocation` calls `tryServiceWithFallbacks(query)` without the `expectedState` argument, so it is dead code in the main path. The "100% state validation" claims are unsupported.
- Jest-style unit tests, a `RequestQueue` class, pluggable service classes, and KML/shapefile exporters are all illustrative, not real.

`docs/api-reference.md` flag documentation is broadly accurate, but `main()` is the authority.

## Configuration

API keys resolve in this order: CLI flag (`--opencage-api-key`, `--google-api-key`) → `process.env` → `.env` via dotenv. `.envrc` (`dotenv`) makes direnv load the same file. `.env` and `.env.example` document `OPENCAGE_API_KEY` and `GOOGLE_GEOCODING_API_KEY`.

`geocodeReports` currently prints all resolved keys (truncated to 8 chars) plus several `DEBUG` blocks on every run; the stub geocoder's constructor dumps its entire options object. That noise is leftover debugging, safe to remove.

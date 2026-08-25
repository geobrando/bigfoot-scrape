# Architecture and Technical Implementation

## System Overview

The BFRO Data Management System is built as a modular Node.js application with clear separation of concerns:

```
┌─────────────────┐    ┌─────────────────┐    ┌─────────────────┐
│   bfro-manager  │───▶│  bfro-scraper   │───▶│ BFRO Website    │
│   (CLI & Logic) │    │  (Web Scraping) │    │ (Data Source)   │
└─────────────────┘    └─────────────────┘    └─────────────────┘
         │                       │
         ▼                       ▼
┌─────────────────┐    ┌─────────────────┐
│ bfro-geocoder   │    │  File System    │
│ (Multi-Service) │    │  (JSON/CSV)     │
└─────────────────┘    └─────────────────┘
         │                       ▲
         ▼                       │
┌─────────────────┐              │
│ Geocoding APIs  │──────────────┘
│ (OpenCage/etc.) │
└─────────────────┘
```

## Core Components

### 1. bfro-manager.js - Main Application Controller

**Purpose**: CLI interface and workflow orchestration

**Key Responsibilities**:
- Command line argument parsing
- Workflow coordination (scrape → geocode → process)
- API key management and service configuration
- Error handling and user feedback
- Status reporting and tracking

**Design Pattern**: Command pattern with service orchestration

```javascript
class BFROManager {
    constructor(options) {
        this.scraper = new BFROScraper(options);
        this.dataDir = options.dataDir || './bfro_data';
        this.files = {
            mainDatabase: 'bfro_sightings.json',
            csvExport: 'bfro_sightings.csv',
            geojsonExport: 'bfro_sightings.geojson'
        };
    }

    async performWorkflow() {
        // Scrape → Geocode → Process → Export
    }
}
```

### 2. bfro-scraper.js - Web Scraping Engine

**Purpose**: Extract structured data from BFRO website

**Key Responsibilities**:
- HTTP request management with rate limiting
- HTML parsing and data extraction
- Incremental vs full scraping logic
- Error handling and retry mechanisms
- Progress tracking and logging

**Design Patterns**: 
- Producer-Consumer (request queue)
- Template Method (scraping workflow)
- State Management (tracking)

**Architecture**:
```javascript
class BFROScraper {
    // Delegates rate limiting, concurrency and retries to lib/request-queue
    async makeRequest(url)

    // Hierarchical data extraction
    async getStates() → getCounties() → getReportIds() → getReportDetails()

    // Workflow methods; both merge into the database rather than overwriting it
    async performFullScrape()      // checkpoints after each state
    async performIncrementalUpdate()
}
```

Report parsing lives in `lib/report-parser.js`. BFRO marks every field up as
`<p><span class="field">LABEL:</span> value</p>`, so the labels are read off the
markup. An earlier version flattened the page to text and ran per-field regexes
over it, which silently lost every value beginning with a capital letter.

### 3. bfro-geocoder.js - Multi-Service Geocoding

**Purpose**: Convert location descriptions to coordinates using multiple services

**Key Responsibilities**:
- Multi-service geocoding with fallback
- Enhanced road query building
- State and US-bounds validation of results
- Caching and performance optimization
- Service usage tracking and cost management

**Design Patterns**:
- Strategy Pattern (multiple geocoding services)
- Chain of Responsibility (fallback services)
- Decorator Pattern (enhanced queries with road data)

**Service Flow**:
```
Primary Query → [OpenCage] → Success? → Return
     ↓ Failed                              ↑
Road-Enhanced → [OpenCage] → Success? ────┘
     ↓ Failed                              ↑
Fallback Query → [Google] → Success? ─────┘
     ↓ Failed                              ↑
Final Fallback → [Nominatim] → Return ────┘
```

### 4. Data Processing Pipeline

**Input**: Raw scraped JSON data
**Output**: Multiple optimized formats

```
bfro_sightings.json
        │
        ▼
┌───────────────┐
│ Data Quality  │ ← Quality scoring algorithm
│ Assessment    │
└───────────────┘
        │
        ▼
┌───────────────┐
│ CSV Export    │ ← Analysis-ready format
│ Generation    │
└───────────────┘
        │
        ▼
┌───────────────┐
│ GeoJSON       │ ← Mapping format with features
│ Generation    │
└───────────────┘
```

## Data Flow Architecture

### 1. Scraping Data Flow

```
BFRO Website
    │ HTTP Requests
    ▼
Raw HTML Pages
    │ cheerio parsing
    ▼
Structured Objects
    │ Enhancement
    ▼
Enhanced Reports
    │ JSON serialization
    ▼
bfro_sightings.json
```

### 2. Geocoding Data Flow

```
bfro_sightings.json
    │ Load reports
    ▼
Location Query Building
    │ + nearestRoad enhancement
    ▼
Multi-Service Geocoding
    │ OpenCage → Google → Nominatim
    ▼
Coordinate Results
    │ State validation
    ▼
Enhanced Reports
    │ Save with coordinates
    ▼
Updated bfro_sightings.json
```

### 3. Export Data Flow

```
bfro_sightings.json
    │
    ├─────────────────┐
    │                 │
    ▼                 ▼
CSV Export       GeoJSON Export
    │                 │
    ▼                 ▼
Statistical      Mapping
Analysis         Applications
```

## File System Architecture

### Directory Structure
```
bfro_data/
├── bfro_sightings.json      # Master database
├── bfro_sightings.csv       # Analysis export
├── bfro_sightings.geojson   # Mapping export
├── scrape_tracking.json     # System metadata
├── cache/
│   └── geocoding_cache.json # Request cache
└── logs/
    ├── bfro_full_scrape_2024-01-15T10-30-00.log
    ├── bfro_geocoding_2024-01-15T11-45-00.log
    └── bfro_status_2024-01-15T12-00-00.log
```

### Data Schema Design

**Core Report Structure**:
```javascript
{
  // Identifiers
  "id": "12345",
  "reportNumber": "12345",
  
  // Temporal data. BFRO writes free text, so these stay strings.
  "date": "June 2023",
  "year": "Early 1990's",
  "season": "Summer",
  "month": "June",
  
  // Location hierarchy
  "stateName": "Washington",
  "stateCode": "wa",
  "countyName": "Jefferson",
  "nearestTown": "Port Townsend",
  "nearestRoad": "Highway 101",
  "locationDetails": "Near the old logging road...",
  
  // Report content
  "reportTitle": "Sighting report title",
  "observed": "Large bipedal creature...",
  "classification": "Class A",
  "submittedBy": "witness",
  "followUpInvestigation": "BFRO investigator notes...",
  
  // Geocoding results
  "latitude": 47.1234,
  "longitude": -123.5678,
  "confidence": 0.85,
  "service": "opencage",
  "geocoded_at": "2024-01-15T10:30:00Z",
  
  // Metadata
  "scrapedAt": "2024-01-15T10:30:00Z",
  "dataVersion": "2.0",
  "geocoded": true
}
```

## Geocoding Architecture

### Enhanced Query Building

The system builds location queries using a hierarchical approach:

Defined once in `lib/location-query.js` and imported by both the geocoder and
the cache-restore script:

```javascript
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
```

### Road Reference Enhancement

Transforms road references for better geocoding:

```javascript
"Hwy 101"     → "Highway 101"   // leading abbreviation, before a route number
"Main St"     → "Main Street"   // trailing abbreviation
"Old Logging" → "Old Logging Road"
"St Helens"   → "St Helens Road" // not "Street Helens"
"I-90"        → "I-90"           // route designators left alone
```

## Performance Optimizations

### 1. Request queue (`lib/request-queue.js`)

Concurrency and rate limiting are enforced in one place. The slot is claimed
synchronously before any `await`, which is what makes `maxConcurrent` a real
bound:

```javascript
#pump() {
    while (this.active < this.maxConcurrent && this.pending.length > 0) {
        const item = this.pending.shift();
        this.active++;          // claimed before any awaiting happens
        this.#run(item);
    }
}
```

Retries are re-queued rather than run recursively, so a retry also waits its
turn behind other pending work.

### 2. Caching (`lib/location-query.js` + the geocoder)

```javascript
generateQueryHash(query) {
    return crypto.createHash('sha256')
                 .update(query.toLowerCase().trim())
                 .digest('hex')
                 .substring(0, 16);
}
```

Every rung of the escalation ladder is cached under its own key, and failures
are cached as `null` so they are not retried. The cache is written through a
temporary file and renamed, so an interrupted run cannot truncate it.

### 3. Checkpointing

A full scrape saves after each state and clears its in-memory buffer, so a crash
costs at most one state rather than the whole run. Saves go through
`SightingsDatabase.merge`, which keys on report id.

## Data integrity

`lib/database.js` is the only thing that writes `bfro_sightings.json`. It:

- backs up the previous contents before every write;
- refuses to replace the database with less than 90% of its report count unless
  `allowShrink` is passed;
- throws on a corrupt database rather than reporting it as empty, so a parse
  error cannot be followed by a write that destroys the file;
- merges by report id, so re-scraping cannot duplicate reports and cannot
  clobber coordinates the scraper does not produce.

## Validation

There is no bounding-box validation. `state-bounding-boxes.csv` sits in the
repository but no code reads it. What actually runs is:

- **US bounds** — a coordinate box covering the states plus Alaska and Hawaii,
  applied to every result.
- **State match** — the geocoder's `formatted_address` must contain the report's
  own `stateName`. This is a substring test, not a geometric one, and it is
  applied per service attempt.

## Security Considerations

### 1. API Key Management

- Environment variable precedence
- No API keys in logs or error messages
- Secure key validation

### 2. Rate Limiting

- Configurable delays per service
- Respect service terms of service
- Automatic backoff on errors

### 3. Data Validation

- Input sanitization for file paths
- State boundary validation
- Schema validation for JSON exports

## Testing

`node:test`, no framework dependency. Run with `npm test`.

| File | Covers |
|------|--------|
| `report-parser.test.js` | Field extraction, against saved BFRO HTML fixtures |
| `database.test.js` | Backup, shrink guard, merge semantics |
| `geocoder.test.js` | Fallback chain, validation, caching, quotas (axios stubbed) |
| `location-query.test.js` | Query building and cache-key stability |
| `request-queue.test.js` | Concurrency bound, rate limiting, retries |
| `csv.test.js` | RFC 4180 encoding |
| `data-manager.test.js` | CSV and GeoJSON output shape |
| `scraper.test.js` | Merge-not-overwrite, failure recording |

No test performs network I/O. Scraper coverage uses fixtures in
`test/fixtures/`; geocoder tests replace `axios.get`, so the suite never
contacts a paid API.

Two invariants are worth calling out because violating them is silent:

- `test/location-query.test.js` pins the query format. If it fails, every
  cached geocoding result has been invalidated.
- `test/geocoder.test.js` asserts that a total geocoding miss produces no
  coordinates. A previous stub returned `Math.random()` values instead.

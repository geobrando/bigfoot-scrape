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
    // Queue-based request management
    async makeRequest(url, retries = 0) {
        // Rate limiting + retry logic
    }

    // Hierarchical data extraction
    async getStates() → getCounties() → getReportIds() → getReportDetails()
    
    // Workflow methods
    async performFullScrape()
    async performIncrementalUpdate()
}
```

### 3. bfro-geocoder.js - Multi-Service Geocoding

**Purpose**: Convert location descriptions to coordinates using multiple services

**Key Responsibilities**:
- Multi-service geocoding with fallback
- Enhanced road query building
- State validation using boundary data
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
├── state-boundary-box.csv   # Validation data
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
  
  // Temporal data
  "date": "June 2023",
  "year": 2023,
  "season": "Summer",
  "timeOfDay": "evening",
  
  // Location hierarchy
  "stateName": "Washington",
  "stateCode": "wa",
  "countyName": "Jefferson",
  "nearestTown": "Port Townsend",
  "nearestRoad": "Highway 101",
  "locationDetails": "Near the old logging road...",
  
  // Report content
  "title": "Sighting report title",
  "observed": "Large bipedal creature...",
  "classification": "Class A",
  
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

```javascript
buildLocationQuery(report) {
    const parts = [];
    
    // 1. Primary description
    if (report.locationDetails) {
        parts.push(report.locationDetails);
    }
    
    // 2. Road enhancement (NEW)
    if (report.nearestRoad) {
        const formattedRoad = this.formatRoadReference(report.nearestRoad);
        parts.push(formattedRoad);
    }
    
    // 3. Geographic hierarchy
    parts.push(report.nearestTown);
    parts.push(`${report.countyName} County`);
    parts.push(report.stateName);
    parts.push('USA');
    
    return parts.join(', ');
}
```

### Road Reference Enhancement

Transforms road references for better geocoding:

```javascript
"Hwy 101" → "Highway 101"
"Main St" → "Main Street"  
"Old logging road" → "Old logging road Road"
```

### State Validation System

Uses `state-boundary-box.csv` for geographic validation:

```javascript
validateState(coordinates, expectedState) {
    const stateBounds = this.loadStateBoundaryBox(expectedState);
    const [lat, lng] = coordinates;
    
    return lat >= stateBounds.south && 
           lat <= stateBounds.north &&
           lng >= stateBounds.west && 
           lng <= stateBounds.east;
}
```

## Performance Optimizations

### 1. Request Queue Management

```javascript
class RequestQueue {
    constructor(maxConcurrent = 3, delay = 2000) {
        this.queue = [];
        this.active = 0;
        this.maxConcurrent = maxConcurrent;
        this.delay = delay;
    }
    
    async add(requestFn) {
        return new Promise((resolve, reject) => {
            this.queue.push({ requestFn, resolve, reject });
            this.process();
        });
    }
}
```

### 2. Intelligent Caching

```javascript
// Hash-based cache keys for efficient storage
generateCacheKey(query) {
    return crypto.createHash('sha256')
                 .update(query.toLowerCase().trim())
                 .digest('hex')
                 .substring(0, 16);
}

// Cache hit optimization
async geocodeLocation(report) {
    const cacheKey = this.generateCacheKey(query);
    if (this.cache.has(cacheKey)) {
        return this.cache.get(cacheKey);
    }
    // ... proceed with geocoding
}
```

### 3. Incremental Processing

The system tracks processed items to avoid redundant work:

```javascript
// Tracking system
this.tracking = {
    scrapedReports: new Set(),      // Already scraped report IDs
    stateLastUpdated: {},           // Last update timestamp per state
    geocodingStats: {},             // Service performance metrics
    lastFullScrape: null,
    lastIncrementalScrape: null
};
```

## Error Handling and Resilience

### 1. Layered Error Handling

```javascript
// Application level
try {
    await this.performFullScrape();
} catch (error) {
    await this.logError(error, 'Full scrape failed');
    throw error;
}

// Service level  
async makeRequest(url, retries = 0) {
    try {
        return await this.client.get(url);
    } catch (error) {
        if (retries < this.maxRetries) {
            return this.makeRequest(url, retries + 1);
        }
        throw error;
    }
}
```

### 2. Graceful Degradation

```javascript
// Geocoding fallback chain
async geocodeLocation(report) {
    // Try primary service
    let result = await this.tryPrimaryService(query);
    
    // Try enhanced road queries
    if (!result && report.nearestRoad) {
        result = await this.tryRoadEnhancedQueries(report);
    }
    
    // Try fallback services
    if (!result) {
        result = await this.tryFallbackServices(query);
    }
    
    return result; // May be null, but system continues
}
```

### 3. Data Integrity

```javascript
// Automatic backups before major operations
async geocodeReports(reports) {
    const timestamp = new Date().toISOString().replace(/:/g, '-');
    const backupFile = `bfro_sightings_backup_${timestamp}.json`;
    await fs.copyFile(this.mainDatabase, backupFile);
    
    // Proceed with geocoding...
}
```

## Logging and Monitoring

### 1. Structured Logging

```javascript
async log(level, message, data = null) {
    const logEntry = {
        timestamp: new Date().toISOString(),
        level: level,
        message: message,
        data: data,
        session: this.sessionId
    };
    
    // Console output with colors
    console.log(`${this.colors[level]}${message}${this.colors.RESET}`);
    
    // File output with JSON structure
    await fs.appendFile(this.currentLogFile, JSON.stringify(logEntry) + '\n');
}
```

### 2. Performance Metrics

```javascript
// Service usage tracking
this.serviceStats = {
    google: { attempts: 0, successful: 0, failed: 0 },
    opencage: { attempts: 0, successful: 0, failed: 0 },
    nominatim: { attempts: 0, successful: 0, failed: 0 }
};

// Session tracking
this.sessionMetrics = {
    startTime: Date.now(),
    reportsProcessed: 0,
    errorsEncountered: 0,
    cacheHitRate: 0
};
```

## Extensibility Design

### 1. Plugin Architecture for Geocoding Services

```javascript
// Easy to add new services
class BFROGeocoder {
    constructor(options) {
        this.services = {
            google: new GoogleGeocodingService(options.googleApiKey),
            opencage: new OpenCageService(options.opencageApiKey),
            nominatim: new NominatimService(),
            // Add new services here
            mapbox: new MapboxService(options.mapboxApiKey)
        };
    }
}
```

### 2. Configurable Export Formats

```javascript
// Easy to add new export formats
async processData(options) {
    const processors = {
        csv: this.createAnalysisCSV,
        geojson: this.createGeoJSON,
        kml: this.createKML,        // Future format
        shapefile: this.createSHP   // Future format
    };
    
    for (const [format, processor] of Object.entries(processors)) {
        if (options.formats.includes(format)) {
            await processor(reports);
        }
    }
}
```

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

## Testing Strategy

### 1. Unit Testing

```javascript
// Service-level testing
describe('BFROGeocoder', () => {
    it('should format road references correctly', () => {
        const geocoder = new BFROGeocoder();
        expect(geocoder.formatRoadReference('Hwy 101')).toBe('Highway 101');
    });
});
```

### 2. Integration Testing

```javascript
// End-to-end workflow testing
describe('BFRO Manager Integration', () => {
    it('should complete test workflow', async () => {
        const manager = new BFROManager({ dataDir: './test_data' });
        await manager.scraper.testScrapeAlaska();
        // Verify outputs...
    });
});
```

### 3. Performance Testing

- Load testing with large datasets
- Geocoding service response time monitoring
- Memory usage profiling

This architecture provides a solid foundation for scalable, maintainable, and extensible BFRO data processing.
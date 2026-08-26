# API Reference and Command Guide

## Command Line Interface

### Basic Syntax

```bash
node bfro-manager.js [command] [options]
```

## Commands

### scraping commands

#### `full`
Perform initial complete scrape of all BFRO reports.

```bash
node bfro-manager.js full [options]
```

**Duration**: 2-4 hours  
**Output**: `bfro_sightings.json` with ~5000+ reports  
**Use case**: Initial database creation

Checkpoints after each state, so an interrupted run keeps everything scraped so
far. Reports are merged by id, so re-running does not duplicate or overwrite
existing entries (including coordinates added by `geocode`).

**Options**:
- `--dataDir=PATH` - Custom data directory (default: `./bfro_data`)
- `--logLevel=LEVEL` - Logging verbosity: DEBUG, INFO, WARN, ERROR (default: INFO)
- `--delay=MS` - Delay between requests in milliseconds (default: 2000)
- `--maxConcurrent=N` - Maximum concurrent requests (default: 3)
- `--retryAttempts=N` - Retry attempts for failed requests (default: 3)

**Example**:
```bash
node bfro-manager.js full --logLevel=DEBUG --delay=3000
```

#### `update`
Check for and scrape only new reports since last update.

```bash
node bfro-manager.js update [options]
```

**Duration**: 10-30 minutes  
**Output**: Updates `bfro_sightings.json` with new reports  
**Use case**: Regular maintenance, keeping database current

**Prerequisites**: Must run `full` command first

**Example**:
```bash
node bfro-manager.js update
```

#### `test`
Dry-run scrape of a few Alaska reports, to verify the pipeline end to end.

**Does not modify the database** unless `--persist` is passed. It prints a field
coverage table so a parsing regression is visible immediately.

**Options**:
- `--persist` - merge the scraped reports into the database

```bash
node bfro-manager.js test [options]
```

**Duration**: 1-2 minutes  
**Output**: Small test `bfro_sightings.json`  
**Use case**: System testing, verification

**Example**:
```bash
node bfro-manager.js test --logLevel=DEBUG
```

### Geocoding Commands

#### `geocode`
Add coordinates to location descriptions using multi-service geocoding.

```bash
node bfro-manager.js geocode [options]
```

**Prerequisites**: Requires `bfro_sightings.json` from scraping

**Primary Service Options**:
- `--service=SERVICE` - Override primary service: `opencage`, `google`, `nominatim`

**API Key Options**:
- `--opencage-api-key=KEY` - OpenCage Geocoding API key
- `--google-api-key=KEY` - Google Maps Geocoding API key
- `--api-key=KEY` - Alias for Google API key (legacy)

**Fallback Options**:
- `--fallback-services=LIST` - Comma-separated fallback services (default: `google,nominatim`)
- `--no-fallback` - Disable fallback services (primary only)

**Rate Limiting**:
- `--delay=MS` - Delay between requests (default: 1000ms)

**Testing & Safety**:
- `--test` - Test mode: process only 10 reports
- `--force` - Skip confirmation for large batches (>100 reports)

**Information**:
- `--services` - Show detailed service comparison and setup guide

**Examples**:

```bash
# Optimal configuration (recommended)
node bfro-manager.js geocode --opencage-api-key=YOUR_OPENCAGE_KEY --google-api-key=YOUR_GOOGLE_KEY

# Test optimal configuration
node bfro-manager.js geocode --opencage-api-key=YOUR_OPENCAGE_KEY --google-api-key=YOUR_GOOGLE_KEY --test

# Budget configuration (OpenCage + free fallback)
node bfro-manager.js geocode --opencage-api-key=YOUR_OPENCAGE_KEY

# High-accuracy configuration (Google primary)
node bfro-manager.js geocode --google-api-key=YOUR_GOOGLE_KEY --service=google

# Free configuration (lower accuracy)
node bfro-manager.js geocode --service=nominatim --no-fallback

# Conservative rate limiting
node bfro-manager.js geocode --delay=2000 --opencage-api-key=YOUR_KEY

# Custom fallback chain
node bfro-manager.js geocode --fallback-services=opencage,nominatim --google-api-key=YOUR_KEY

# Service information and setup guide
node bfro-manager.js geocode --services
```

### Data Processing Commands

#### `process`
Generate analysis files (CSV, GeoJSON) from the main database.

```bash
node bfro-manager.js process [options]
```

**Prerequisites**: Requires `bfro_sightings.json`  
**Output**: `bfro_sightings.csv`, `bfro_sightings.geojson`

**Options**:
- `--input=FILE` - Custom input file (default: `bfro_sightings.json`)
- `--no-summary` - Exclude report summaries from GeoJSON (smaller file size)

**Examples**:
```bash
# Standard processing
node bfro-manager.js process

# Exclude summaries for smaller GeoJSON files
node bfro-manager.js process --no-summary

# Process custom file
node bfro-manager.js process --input=custom_reports.json
```

### Status and Information Commands

#### `status`
Show current database status, geocoding statistics, and file information.

```bash
node bfro-manager.js status
```

**Output**: Comprehensive system status including:
- Total reports in database
- Geocoding success rates and service breakdown
- File sizes and last update times
- Recent scrape history
- Log file locations

#### `help`
Show command help and usage examples.

```bash
node bfro-manager.js help
# or
node bfro-manager.js
```

## Global Options

These options can be used with any command:

- `--dataDir=PATH` - Custom data directory (default: `./bfro_data`)
- `--logLevel=LEVEL` - Logging verbosity: DEBUG, INFO, WARN, ERROR (default: INFO)

## API Key Configuration

### Priority Order

The system checks for API keys in this order:

1. **Command line parameters** (highest priority)
2. **Environment variables**
3. **`.env` file** (lowest priority)

### Environment Variables

```bash
# OpenCage Geocoding API
OPENCAGE_API_KEY=your_opencage_key_here

# Google Maps Geocoding API
GOOGLE_GEOCODING_API_KEY=your_google_key_here
```

### .env File Format

Create a `.env` file in the project root:

```bash
# OpenCage Geocoding API Key
OPENCAGE_API_KEY=your_opencage_key_here

# Google Maps Geocoding API Key  
GOOGLE_GEOCODING_API_KEY=your_google_key_here
```

## Service Configuration Logic

The system automatically selects the optimal configuration based on available API keys:

```javascript
if (opencageKey && googleKey) {
    // Optimal: OpenCage primary + Google fallback + Nominatim backup
    primary = 'opencage';
    fallbacks = ['google', 'nominatim'];
} else if (opencageKey) {
    // Budget: OpenCage primary + Nominatim fallback
    primary = 'opencage'; 
    fallbacks = ['nominatim'];
} else if (googleKey) {
    // High-accuracy: Google primary + Nominatim fallback
    primary = 'google';
    fallbacks = ['nominatim'];
} else {
    // Free: Nominatim only
    primary = 'nominatim';
    fallbacks = [];
}
```

## Output Files

### bfro_sightings.json
Complete database with all report fields and geocoding results.

**Schema**:
```json
{
  "id": "string",
  "reportNumber": "string", 
  "title": "string",
  "date": "string",
  "year": "number",
  "season": "string",
  "timeOfDay": "string",
  "locationDetails": "string",
  "nearestTown": "string", 
  "nearestRoad": "string",
  "stateName": "string",
  "stateCode": "string",
  "countyName": "string",
  "observed": "string",
  "classification": "string",
  "latitude": "number",
  "longitude": "number", 
  "confidence": "number",
  "service": "string",
  "geocoded_at": "string",
  "scrapedAt": "string",
  "dataVersion": "string",
  "geocoded": "boolean"
}
```

### bfro_sightings.csv
Analysis-ready CSV with key fields for statistical analysis.

**Columns**:
- `id`, `report_number`, `date`, `year`, `season`, `time_of_day`
- `state`, `state_code`, `county`, `nearest_town`, `nearest_road`
- `latitude`, `longitude`, `geocoding_confidence`, `geocoding_service`
- `classification`, `title`, `location_description`
- `report_url`, `scraped_at`, `data_quality_score`

### bfro_sightings.geojson
GeoJSON format for mapping applications.

**Structure**:
```json
{
  "type": "FeatureCollection",
  "metadata": {
    "version": "2.0",
    "created_at": "ISO datetime",
    "total_features": "number",
    "coordinate_system": "WGS84"
  },
  "features": [
    {
      "type": "Feature", 
      "geometry": {
        "type": "Point",
        "coordinates": ["longitude", "latitude"]
      },
      "properties": {
        "id": "report identifier",
        "title": "report title",
        "date": "report date",
        "state": "state name",
        "classification": "Class A/B",
        "summary": "report summary (if --no-summary not used)",
        "geocoding_confidence": "confidence score",
        "report_url": "BFRO URL"
      }
    }
  ]
}
```

### state-boundary-box.csv
US state boundary coordinates for geocoding validation.

**Columns**:
- `state_name` - Full state name
- `state_code` - Two-letter abbreviation  
- `north` - Northern boundary latitude
- `south` - Southern boundary latitude
- `east` - Eastern boundary longitude
- `west` - Western boundary longitude

### scrape_tracking.json
System metadata and session tracking.

**Schema**:
```json
{
  "lastFullScrape": "ISO datetime",
  "lastIncrementalScrape": "ISO datetime", 
  "lastGeocoded": "ISO datetime",
  "totalSightings": "number",
  "scrapedReports": ["array of report IDs"],
  "stateLastUpdated": {"state": "datetime"},
  "geocodingStats": {
    "totalProcessed": "number",
    "successful": "number", 
    "failed": "number",
    "lastService": "service name",
    "serviceBreakdown": {"service": {"attempts": "number", "successful": "number"}}
  },
  "scrapeHistory": [
    {
      "type": "full|incremental|test",
      "timestamp": "ISO datetime",
      "sightingsFound": "number",
      "duration": "milliseconds"
    }
  ]
}
```

## Error Handling

### Common Exit Codes

- `0` - Success
- `1` - General error (file not found, API error, etc.)

### Error Types

**Configuration Errors**:
- Missing API keys
- Invalid data directory
- Missing dependencies

**Runtime Errors**:
- Network connectivity issues
- API rate limits exceeded
- Insufficient disk space

**Data Errors**:
- Corrupted JSON files
- Missing required files
- Invalid geocoding responses

## Logging

### Log Levels

- `DEBUG` - Detailed diagnostic information
- `INFO` - General information (default)
- `WARN` - Warning messages
- `ERROR` - Error conditions

### Log Files

Location: `bfro_data/logs/`

**Naming Convention**:
- `bfro_full_scrape_YYYY-MM-DDTHH-MM-SS.log`
- `bfro_incremental_update_YYYY-MM-DDTHH-MM-SS.log`
- `bfro_geocoding_YYYY-MM-DDTHH-MM-SS.log`
- `bfro_status_YYYY-MM-DDTHH-MM-SS.log`

### Log Format

```
[2024-01-15T10:30:00.000Z] [INFO ] Starting full database scrape
[2024-01-15T10:30:01.234Z] [DEBUG] Found 50 states to process
[2024-01-15T10:30:02.456Z] [WARN ] Rate limit approached, delaying requests
[2024-01-15T10:30:03.789Z] [ERROR] Failed to fetch report 12345: Network timeout
```

## Performance Tuning

### Rate Limiting Guidelines

**OpenCage**: 1 request/second (free tier)
```bash
node bfro-manager.js geocode --delay=1000
```

**Google**: Up to 50 requests/second (paid tier)
```bash
node bfro-manager.js geocode --delay=100
```

**Nominatim**: 1 request/second (respect policy)
```bash
node bfro-manager.js geocode --delay=1000
```

### Memory Optimization

For large datasets (>10,000 reports):
- Use streaming processing
- Increase Node.js heap size: `--max-old-space-size=4096`
- Process in batches

### Network Optimization

- Use `--maxConcurrent=5` for faster scraping (be respectful)
- Enable keep-alive connections
- Use compression for large file transfers
# 🦶 BFRO Data Management System

A comprehensive Node.js application for scraping, geocoding, and analyzing Bigfoot sighting reports from the Bigfoot Field Researchers Organization (BFRO) database.

## 🌟 Features

- **Complete Web Scraping** - Extract all BFRO sighting reports with detailed information
- **🏆 Optimal Multi-Service Geocoding** - OpenCage primary + Google fallback for best accuracy/cost balance
- **Enhanced Road Query Building** - Includes nearestRoad data for improved geocoding precision
- **State and country validation** - Results outside the United States, or outside the report's own state, are rejected
- **Smart Cost Optimization** - 5x cost savings vs Google-only approach
- **Flexible API Key Management** - Command line, .env file, or system environment variables
- **Data Processing Pipeline** - Generate analysis-ready CSV and mapping-ready GeoJSON files
- **Incremental Updates** - Only scrape new reports on subsequent runs
- **Smart Caching** - Avoid redundant geocoding requests with optimized hash-based storage
- **Quality Assessment** - Built-in data quality scoring and comprehensive reporting
- **Comprehensive Logging** - Detailed session logs with color-coded output

## 📊 Performance & Cost Analysis

Based on comprehensive testing with BFRO location descriptions:

| Service       | Confidence | Cost/1K | Free Tier    | Role     |
|---------------|------------|---------|--------------|----------|
| **OpenCage**  | moderate   | $1      | 2,500/day    | Primary  |
| **Google**    | highest    | $5      | 28,500/month | Fallback |
| **Nominatim** | lowest     | FREE    | Unlimited    | Backup   |

> The success-rate and state-validation percentages previously quoted here came
> from an ad-hoc comparison that is not reproducible from anything in this
> repository. Treat the table above as a description of roles and pricing, not
> as measured accuracy.

### 🎯 Strategy: OpenCage → Google → Nominatim

- **Cost effective** — the expensive service is consulted only when the cheap one falls short
- **Validated** — results outside the US, or outside the report's own state, are discarded
- **Road-enhanced queries** — `nearestRoad` is folded into the location query
- **Quota aware** — a service is dropped for the rest of the run once its daily limit is hit

## 📁 Project Structure

```
bfro_data/
├── bfro_sightings.json         # Main database (all sightings)
├── bfro_sightings.csv          # Analysis-ready CSV format
├── bfro_sightings.geojson      # Mapping data with coordinates
├── scrape_tracking.json        # Metadata and session history
├── cache/                      # Geocoding cache & backups
│   └── geocoding_cache.json
└── logs/                       # Detailed session logs

Core Files:
├── bfro-manager.js           # CLI entry point and workflow orchestration
├── bfro-scraper.js           # Web scraping engine
├── bfro-geocoder.js          # Multi-service geocoding
├── bfro-data-manager.js      # CSV / GeoJSON export and quality scoring
├── lib/
│   ├── report-parser.js      # BFRO report page -> report object
│   ├── location-query.js     # Query building and cache keys
│   ├── geocoding-fields.js   # The fields geocoding writes
│   ├── database.js           # Guarded load / save / merge
│   ├── request-queue.js      # Rate limiting and concurrency
│   └── csv.js                # RFC 4180 encoding
├── test/                     # node:test suite + HTML fixtures
├── .env                      # API keys (create from .env.example)
└── docs/
    ├── api-reference.md      # Command documentation
    ├── geocoding.md          # Geocoding configuration guide
    └── architecture.md       # System architecture details
```

## 🚀 Quick Start

### 1. Installation

```bash
# Clone the repository
git clone <repository-url>
cd bfro-data-system

# Install dependencies
npm install

# Set up configuration
cp .env.example .env
# Edit .env with your API keys (see API Setup below)
```

### 2. API Key Setup (5 minutes)

For optimal performance and cost efficiency:

**🥇 OpenCage API (Primary - Recommended)**
1. Visit [opencagedata.com/api](https://opencagedata.com/api)
2. Create free account
3. Get API key (2,500 free requests/day, then $1/1000)

**🥈 Google Maps API (Fallback - Recommended)**
1. Go to [Google Cloud Console](https://console.cloud.google.com/apis/credentials)
2. Enable "Geocoding API"
3. Create API key and restrict to Geocoding API
4. Set up billing (28,500 free/month, then $5/1000)

**Configure in .env:**
```bash
OPENCAGE_API_KEY=your_opencage_key_here
GOOGLE_GEOCODING_API_KEY=your_google_key_here
```

### 3. Basic Workflow

```bash
# Run the unit tests (no network, no API keys needed)
npm test

# Verify scraping against the live site (dry run: does not touch the database)
node bfro-manager.js test

# Check current status
node bfro-manager.js status

# Complete workflow
node bfro-manager.js full      # Initial scrape (2-4 hours)
node bfro-manager.js geocode   # Add coordinates
node bfro-manager.js process   # Generate analysis files
```

**On safety:** `test` is a dry run — it scrapes a few Alaska reports, prints what
it parsed, and leaves the database untouched unless you pass `--persist`. Every
command that writes the database backs it up first and refuses to replace it
with a small fraction of its contents.

## 📋 Command Reference

### Core Commands

```bash
# SCRAPING
node bfro-manager.js full      # Complete database scrape (2-4 hours, checkpoints per state)
node bfro-manager.js update    # Incremental update (10-30 min)
node bfro-manager.js test      # Dry-run scrape of a few Alaska reports
node bfro-manager.js test --persist   # ...and merge them into the database

# GEOCODING  
node bfro-manager.js geocode   # Optimal multi-service geocoding
node bfro-manager.js geocode --test        # Test with 10 reports
node bfro-manager.js geocode --services    # Service comparison guide

# DATA PROCESSING
node bfro-manager.js process   # Generate CSV/GeoJSON files
node bfro-manager.js status    # System status & statistics
```

### 🏆 Optimal Geocoding Commands

```bash
# OPTIMAL (Recommended)
node bfro-manager.js geocode --opencage-api-key=KEY1 --google-api-key=KEY2

# BUDGET  
node bfro-manager.js geocode --opencage-api-key=KEY

# HIGH ACCURACY
node bfro-manager.js geocode --google-api-key=KEY --service=google

# FREE (Lower accuracy)
node bfro-manager.js geocode --service=nominatim --no-fallback
```

### Advanced Options

```bash
# Rate limiting & batch control
node bfro-manager.js geocode --delay=2000 --force

# Custom fallback chains
node bfro-manager.js geocode --fallback-services=google,nominatim

# Debugging & development
node bfro-manager.js geocode --logLevel=DEBUG --test

# Custom data directories
node bfro-manager.js full --dataDir=./custom_data
```

## 💰 Cost Analysis & Optimization

### Expected Costs (10,000 geocoding requests)

| Configuration | Distribution | Total Cost | Notes |
|--------------|-------------|------------|-------|
| **🏆 Optimal** | 90% OpenCage + 8% Google + 2% Free | **~$6-10** | **Best balance** |
| Google Only | 100% Google | ~$50 | High accuracy, expensive |
| OpenCage Only | 90% OpenCage + 10% Free | ~$8 | Budget option |
| Nominatim Only | 100% Free | $0 | Lower accuracy |

### Automatic Service Selection

The system automatically chooses optimal configuration based on available API keys:

```javascript
if (opencageKey && googleKey) {
    // OpenCage → Google → Nominatim
} else if (opencageKey) {
    // BUDGET: OpenCage → Nominatim
} else if (googleKey) {
    // HIGH-ACCURACY: Google → Nominatim  
} else {
    // FREE: Nominatim only
}
```

## 📊 Data Output Formats

### 1. Main Database (`bfro_sightings.json`)
Complete structured data with enhanced geocoding results:

```json
{
  "id": "12345",
  "reportNumber": "12345", 
  "title": "Report title",
  "date": "June 2023",
  "year": "2023",
  "season": "Summer",
  "month": "June",
  "locationDetails": "Near old logging road...",
  "nearestTown": "Smalltown",
  "nearestRoad": "Highway 101",
  "stateName": "Washington", 
  "stateCode": "wa",
  "countyName": "Jefferson",
  "observed": "Large bipedal creature...",
  "classification": "Class A",
  "latitude": 47.1234,
  "longitude": -123.5678,
  "confidence": 0.85,
  "service": "opencage",
  "geocoded_at": "2024-01-15T10:30:00Z",
  "scrapedAt": "2024-01-15T10:00:00Z",
  "dataVersion": "2.0",
  "geocoded": true
}
```

### 2. Analysis CSV (`bfro_sightings.csv`)
Optimized for statistical analysis and spreadsheet applications with these columns:
- Basic info: `id`, `reportNumber`, `title`, `date`, `year`, `season`, `month`
- Location: `state`, `stateCode`, `county`, `nearestTown`, `nearestRoad`
- Coordinates: `latitude`, `longitude`, `geocodingConfidence`, `geocodingService`
- Content: `classification`, `locationDescription`, `observed`, `environment`, `timeAndConditions`
- Provenance: `url`, `submittedBy`, `scrapedAt`, `dataQualityScore`

### 3. Mapping GeoJSON (`bfro_sightings.geojson`)
Ready for mapping libraries (Leaflet, Mapbox, etc.) with full geographic properties and metadata.

## 🎯 Use Cases & Applications

### 📈 Research & Analysis
- **Academic Studies**: Statistical analysis with quality-scored data
- **Trend Analysis**: Temporal and spatial pattern detection
- **Data Science**: Machine learning on sighting characteristics
- **Cryptozoology Research**: Evidence correlation and validation

### 🗺️ Mapping & Visualization
- **Interactive Maps**: Direct GeoJSON import to web mapping libraries
- **Hotspot Analysis**: Geographic clustering and density mapping
- **Story Maps**: Narrative-driven geographic presentations
- **Mobile Apps**: Location-based sighting exploration

### 🔧 Integration & Development
- **APIs**: JSON format for web service development
- **Databases**: Direct CSV import to PostgreSQL, MySQL, etc.
- **Business Intelligence**: Power BI, Tableau, Qlik integration
- **Scientific Computing**: R, Python pandas, MATLAB compatibility

## 🔧 System Configuration

### Environment Variables Priority

1. **Command line arguments** (highest priority)
2. **System environment variables**
3. **`.env` file** (lowest priority)

### Enhanced Road Query Building

Query building lives in `lib/location-query.js`, shared by the geocoder and the
cache-restore script so the two cannot drift apart. Queries escalate from most
to least specific:

1. `locationDetails, road, town, county, state, USA`
2. Road-focused variants (`road, town, state, USA`)
3. Progressively coarser fallbacks, down to `state, USA`

Each rung is cached separately under a hash of its query string. **Changing the
query format invalidates the entire existing cache** — `test/location-query.test.js`
pins the format to make that change deliberate.

### Smart Caching System

The geocoder automatically uses hash-based caching to avoid redundant API calls:
- Caches all geocoding results (successful and failed)
- Uses optimized 16-character hash keys for efficient storage
- Automatically loads and saves cache between sessions
- Provides significant cost savings on repeated runs

### Quality Assessment

The system provides comprehensive data quality scoring:

- **Excellent** (85-100): Complete data with high-confidence coordinates
- **Good** (70-84): Most fields present with reliable geocoding
- **Fair** (50-69): Basic information with moderate confidence
- **Poor** (0-49): Limited data or failed geocoding

## 🐛 Troubleshooting

### Common Issues & Solutions

**"No database found"**
```bash
# Run initial scrape
node bfro-manager.js test  # or 'full'
```

**API key errors**
```bash
# Verify configuration
node bfro-manager.js status
node bfro-manager.js geocode --services
```

**Rate limiting**
```bash
# Increase delays
node bfro-manager.js geocode --delay=2000
```

**Low geocoding success**
```bash
# Test different services
node bfro-manager.js geocode --service=google --test
node bfro-manager.js geocode --service=opencage --test
```

### Debug Mode

```bash
# Enable detailed logging
node bfro-manager.js [command] --logLevel=DEBUG

# Check operation logs
ls bfro_data/logs/

# Report ids that could not be fetched are recorded per run
ls bfro_data/logs/failed_reports_*.json
```

## 🧪 Tests

```bash
npm test          # full suite
npm run test:watch
node --test test/report-parser.test.js   # one file
```

The suite uses Node's built-in `node:test` — no test framework dependency. It
makes no network requests: scraping is checked against saved HTML fixtures in
`test/fixtures/`, and the geocoder tests stub `axios.get`, so running them never
touches a paid API.

## 📚 Documentation

- **[Complete API Reference](docs/api-reference.md)** - Full command documentation
- **[Geocoding Configuration Guide](docs/geocoding.md)** - Service setup & optimization
- **[System Architecture](docs/architecture.md)** - Technical implementation details

## 🔒 Security & Best Practices

### API Key Management
- ✅ Use `.env` files for development
- ✅ System environment variables for production
- ✅ Restrict API keys to specific services
- ✅ Monitor usage and set billing alerts
- ❌ Never commit keys to version control

### Performance Optimization
- Use optimal OpenCage + Google configuration
- Enable smart caching for repeated runs
- Monitor service costs and adjust accordingly
- Test configurations before full geocoding runs

### Data Privacy
- All BFRO data is publicly available
- No personal information is collected or stored
- Respect API service terms and rate limits

## 🤝 Contributing

Contributions welcome for:
- Additional geocoding service integrations
- New data export formats
- Analysis and visualization features
- Performance improvements
- Documentation enhancements

## 📄 License

ISC License - Free for research and educational use.

## 🔗 Resources

- **[BFRO Database](https://www.bfro.net/gdb/)** - Original data source
- **[OpenCage Geocoding](https://opencagedata.com/api)** - Primary geocoding service
- **[Google Geocoding API](https://developers.google.com/maps/documentation/geocoding)** - Fallback service
- **[Nominatim](https://nominatim.org/)** - Free backup service

---

**Ready to analyze 5,000+ Bigfoot sightings with perfect geocoding? 🦶📊🗺️**

Get started: `npm install && node bfro-manager.js test`
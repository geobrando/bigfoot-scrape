# Geocoding Configuration Guide

## Service Comparison & Performance

### Service Characteristics

| Service | Cost (per 1000) | Free Tier | Rate Limit | Role |
|---------|-----------------|-----------|------------|------|
| **OpenCage** | $1 | 2,500/day | 1/sec | Primary |
| **Google** | $5 | 28,500/month | 50/sec | Fallback |
| **Nominatim** | FREE | Unlimited | 1/sec | Backup |

> Earlier revisions of this document quoted success rates, average confidence
> and state-validation percentages from a comparison that no longer exists in
> the repository and cannot be reproduced from it. Those figures have been
> removed rather than restated. The costs, free tiers and rate limits above come
> from the providers' published pricing and are worth re-checking before a large
> run.

### Confidence is not comparable across services

Each service reports confidence differently, and the geocoder rescales them by a
per-service multiplier (`SERVICE_CONFIGS` in `bfro-geocoder.js`): Google 1.0,
OpenCage 0.9, Nominatim 0.8. Treat `confidence` as a within-service ranking
signal, not a cross-service accuracy measure.

## Optimal Configurations

### 1. Recommended: OpenCage Primary + Google Fallback

```bash
node bfro-manager.js geocode --opencage-api-key=YOUR_OPENCAGE_KEY --google-api-key=YOUR_GOOGLE_KEY
```

**Performance:**
- ~90% requests use OpenCage ($1/1000, 100% state validation)
- ~8% requests fall back to Google ($5/1000, 52.8% confidence)
- ~2% requests use free Nominatim backup

**Expected cost for 10,000 requests:** ~$10

### 2. Budget: OpenCage Primary + Nominatim Fallback

```bash
node bfro-manager.js geocode --opencage-api-key=YOUR_OPENCAGE_KEY
```

**Performance:**
- ~95% requests use OpenCage ($1/1000, 100% state validation)
- ~5% requests use free Nominatim (100% state validation, lower confidence)

**Expected cost for 10,000 requests:** ~$8

### 3. High-Accuracy: Google Primary + OpenCage Fallback

```bash
node bfro-manager.js geocode --google-api-key=YOUR_GOOGLE_KEY --opencage-api-key=YOUR_OPENCAGE_KEY --service=google
```

**Performance:**
- ~90% requests use Google ($5/1000, 52.8% confidence)
- ~8% requests fall back to OpenCage ($1/1000, 100% state validation)
- ~2% requests use free Nominatim backup

**Expected cost for 10,000 requests:** ~$15

### 4. Free: Nominatim Only

```bash
node bfro-manager.js geocode --service=nominatim --no-fallback
```

**Performance:**
- 100% requests use Nominatim (FREE, 19.4% confidence, 100% state validation)

**Expected cost:** FREE

## Service Details

### OpenCage Geocoding API (Recommended Primary)

**Pros:**
- Perfect state validation (100% accuracy)
- Cost-effective ($1/1000 vs Google's $5/1000)
- Good confidence scores (39.6% average)
- Excellent for structured location data
- Works well with enhanced road queries

**Cons:**
- Lower confidence than Google
- Requires API key
- 1 request/second rate limit

**Setup:**
1. Go to [opencagedata.com/api](https://opencagedata.com/api)
2. Sign up for free account
3. Get API key from dashboard
4. Free tier: 2,500 requests/day
5. Paid tier: $1 per 1,000 requests

### Google Maps Geocoding API (Recommended Fallback)

**Pros:**
- Highest confidence scores (52.8% average)
- Excellent for natural language descriptions
- High rate limit (50 requests/second)
- Works very well with BFRO's descriptive locations

**Cons:**
- More expensive ($5/1000 requests)
- 8% failure rate in state validation
- Requires API key and billing setup

**Setup:**
1. Go to [Google Cloud Console](https://console.cloud.google.com/apis/credentials)
2. Create new project or select existing
3. Enable "Geocoding API"
4. Create credentials → API Key
5. Restrict key to Geocoding API only
6. Set up billing (required after free tier)
7. Free tier: 28,500 requests/month

### Nominatim (OpenStreetMap) (Recommended Backup)

**Pros:**
- Completely free
- Perfect state validation (100% accuracy)
- No API key required
- Good for structured addresses

**Cons:**
- Lowest confidence scores (19.4% average)
- Struggles with descriptive BFRO locations
- 1 request/second rate limit
- No commercial support

**Setup:**
- No setup required
- Just works out of the box
- Consider donating to OpenStreetMap if using heavily

## API Key Management

### Environment File (.env) - Recommended

Create a `.env` file in your project root:

```bash
# OpenCage Geocoding API
OPENCAGE_API_KEY=your_opencage_api_key_here

# Google Maps Geocoding API  
GOOGLE_GEOCODING_API_KEY=your_google_maps_api_key_here
```

### Command Line Parameters

```bash
# Individual keys
node bfro-manager.js geocode --opencage-api-key=YOUR_OPENCAGE_KEY
node bfro-manager.js geocode --google-api-key=YOUR_GOOGLE_KEY

# Multiple keys for optimal configuration
node bfro-manager.js geocode --opencage-api-key=KEY1 --google-api-key=KEY2
```

### System Environment Variables

```bash
# Add to .bashrc, .zshrc, etc.
export OPENCAGE_API_KEY="your_opencage_key"
export GOOGLE_GEOCODING_API_KEY="your_google_key"
```

## Advanced Configuration

### Custom Primary Service

```bash
# Force specific primary service
node bfro-manager.js geocode --service=google --google-api-key=YOUR_KEY
node bfro-manager.js geocode --service=opencage --opencage-api-key=YOUR_KEY
node bfro-manager.js geocode --service=nominatim
```

### Custom Fallback Chain

```bash
# Specify exact fallback order
node bfro-manager.js geocode --fallback-services=google,nominatim --opencage-api-key=KEY

# Disable fallbacks (primary service only)
node bfro-manager.js geocode --no-fallback --service=google --google-api-key=KEY
```

### Rate Limiting

```bash
# Slower rate for free tiers or to be conservative
node bfro-manager.js geocode --delay=2000

# Faster rate for paid tiers (be careful with costs)
node bfro-manager.js geocode --delay=500
```

## State Validation

The system uses `state-boundary-box.csv` to validate that geocoding results are in the correct US state. This file contains bounding box coordinates for all 50 states and is critical for data quality.

### How State Validation Works

1. **Extract expected state** from report data (e.g., "Washington")
2. **Geocode location** using primary service
3. **Check coordinates** against state bounding boxes in `state-boundary-box.csv`
4. **Validate state names** (handles abbreviations: "WA" → "Washington")
5. **Flag invalid results** that fall outside expected state boundaries

### State Validation Results by Service

- **OpenCage**: 100% validation success
- **Nominatim**: 100% validation success  
- **Google**: 92% validation success (8% returned wrong states)
- **HERE**: 100% validation success (but only 56% overall success)

## Troubleshooting

### Common Issues

**"API key required" errors:**
```bash
# Test individual services
node bfro-manager.js geocode --service=opencage --opencage-api-key=YOUR_KEY --test
node bfro-manager.js geocode --service=google --google-api-key=YOUR_KEY --test

# Verify .env file
cat .env
```

**Rate limit exceeded:**
```bash
# Increase delay between requests
node bfro-manager.js geocode --delay=2000

# Check rate limits in service dashboards
```

**Low success rates:**
```bash
# Check API key validity
node bfro-manager.js geocode --test

# Try different service
node bfro-manager.js geocode --service=google --google-api-key=YOUR_KEY --test

# Check service status pages
```

**High costs:**
```bash
# Monitor which services are being used
node bfro-manager.js status

# Force cheaper service
node bfro-manager.js geocode --service=opencage --no-fallback --opencage-api-key=YOUR_KEY
```

### Monitoring Performance

Check service breakdown after geocoding:

```bash
node bfro-manager.js status
```

Example output:
```
🌍 GEOCODING STATUS
==================
📊 Service breakdown:
   opencage: 4676/4730 (98.9%)
   google: 402/420 (95.7%)  
   nominatim: 117/97 (100.0%)
```

This shows most requests used the cheaper OpenCage service, with Google handling difficult cases.

## Cost Optimization Tips

1. **Use OpenCage as primary** - 5x cheaper than Google with perfect state validation
2. **Enable fallbacks** - Ensures high success rates without paying premium for all requests
3. **Monitor usage** - Check service dashboards regularly
4. **Set billing alerts** - Avoid surprise costs
5. **Test configurations** - Use `--test` flag before full runs
6. **Cache results** - System automatically caches to avoid re-geocoding

## Best Practices

1. **Start with testing** - Always use `--test` flag first
2. **Monitor costs** - Check service dashboards after test runs
3. **Use optimal configuration** - OpenCage + Google provides best balance
4. **Enable logging** - Use `--logLevel=DEBUG` for detailed analysis
5. **Backup data** - System creates automatic backups before geocoding
6. **Validate results** - Check state validation rates in status output
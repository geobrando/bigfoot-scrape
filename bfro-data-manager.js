const fs = require('fs').promises;
const path = require('path');
const { toCsv } = require('./lib/csv');
const { extractYear } = require('./lib/report-parser');

class BFRODataManager {
    constructor(dataDir = './bfro_data') {
        this.dataDir = dataDir;
        this.cacheDir = path.join(dataDir, 'cache');
        this.logsDir = path.join(dataDir, 'logs');
    }

    async initializeDirectories() {
        await fs.mkdir(this.dataDir, { recursive: true });
        await fs.mkdir(this.cacheDir, { recursive: true });
        await fs.mkdir(this.logsDir, { recursive: true });
    }

    async processGeocodedData(inputFile, options = {}) {
        console.log('📄 Processing geocoded BFRO data...');
        
        // Load geocoded data
        const data = await fs.readFile(inputFile, 'utf8');
        const sightings = JSON.parse(data);
        
        console.log(`📊 Loaded ${sightings.length} sightings`);
        
        // Create CSV format
        const csvFile = path.join(this.dataDir, 'bfro_sightings.csv');
        const csv = this.createAnalysisCSV(sightings);
        await fs.writeFile(csvFile, csv);
        console.log(`📊 CSV: bfro_sightings.csv`);
        
        // Create GeoJSON format
        const geojsonFile = path.join(this.dataDir, 'bfro_sightings.geojson');
        const geojson = this.createGeoJSON(sightings, {
            includeSummary: options.includeSummary || false
        });
        await fs.writeFile(geojsonFile, JSON.stringify(geojson, null, 2));
        console.log(`🗺️  GeoJSON: bfro_sightings.geojson`);
        
        // Generate quality report
        const qualityStats = this.generateQualityReport(sightings);
        
        return {
            csv: csvFile,
            geojson: geojsonFile,
            stats: qualityStats.summary
        };
    }

    createGeoJSON(sightings, options = {}) {
        const features = sightings
            .filter(sighting => sighting.latitude && sighting.longitude)
            .map(sighting => ({
                type: "Feature",
                geometry: {
                    type: "Point",
                    coordinates: [
                        parseFloat(sighting.longitude),
                        parseFloat(sighting.latitude)
                    ]
                },
                properties: {
                    // Essential identifiers
                    id: sighting.id,
                    reportNumber: sighting.reportNumber,
                    title: sighting.reportTitle || sighting.title,

                    // Temporal data. `timeOfDay` was published here but nothing
                    // ever populated it; `month` is the real BFRO field.
                    date: sighting.date,
                    season: sighting.season,
                    month: sighting.month,
                    year: this.resolveYear(sighting),

                    // Location context
                    state: sighting.stateName,
                    stateCode: sighting.stateCode,
                    county: sighting.countyName,
                    nearestTown: sighting.nearestTown,
                    nearestRoad: sighting.nearestRoad,
                    locationDescription: sighting.locationDetails,
                    
                    // Report details
                    classification: sighting.classification,
                    summary: options.includeSummary ? sighting.observed : null,
                    
                    // Data quality indicators
                    geocodingConfidence: sighting.confidence,
                    geocodingAccuracy: sighting.accuracy,
                    geocodingService: sighting.service,
                    
                    // Links
                    reportUrl: sighting.url,
                    
                    // Metadata
                    scrapedAt: sighting.scrapedAt,
                    geocodedAt: sighting.geocoded_at
                }
            }));

        return {
            type: "FeatureCollection",
            metadata: {
                version: "2.0",
                created_at: new Date().toISOString(),
                total_features: features.length,
                bbox: this.calculateBoundingBox(features),
                coordinate_system: "WGS84"
            },
            features: features
        };
    }

    createAnalysisCSV(sightings) {
        // `timeOfDay` used to be a column here but no scraper ever produced it,
        // so every row was blank. `month` is a real BFRO field and replaces it.
        const headers = [
            'id', 'reportNumber', 'title', 'date', 'year', 'season', 'month',
            'state', 'stateCode', 'county', 'nearestTown', 'nearestRoad',
            'latitude', 'longitude', 'geocodingConfidence', 'geocodingService',
            'classification', 'locationDescription',
            'observed', 'environment', 'timeAndConditions',
            'url', 'submittedBy', 'scrapedAt', 'dataQualityScore'
        ];

        const rows = sightings.map(sighting => {
            const quality = this.assessDataQuality(sighting);
            return [
                sighting.id,
                sighting.reportNumber,
                sighting.reportTitle || sighting.title,
                sighting.date,
                this.resolveYear(sighting),
                sighting.season,
                sighting.month,
                sighting.stateName,
                sighting.stateCode,
                sighting.countyName,
                sighting.nearestTown,
                sighting.nearestRoad,
                sighting.latitude,
                sighting.longitude,
                sighting.confidence,
                sighting.service,
                sighting.classification,
                sighting.locationDetails,
                sighting.observed,
                sighting.environment,
                sighting.timeAndConditions,
                sighting.url,
                sighting.submittedBy,
                sighting.scrapedAt,
                quality.score
            ];
        });

        // Encoding is centralised so every column is escaped, not just the
        // four that used to be handled by hand.
        return toCsv(headers, rows);
    }

    assessDataQuality(sighting) {
        const quality = {
            score: 0,
            issues: [],
            strengths: []
        };

        // Geocoding quality (40 points max)
        if (sighting.latitude && sighting.longitude) {
            quality.score += 20;
            quality.strengths.push('geocoded');
            
            if (sighting.confidence > 0.8) {
                quality.score += 20;
                quality.strengths.push('high_confidence_location');
            } else if (sighting.confidence > 0.5) {
                quality.score += 10;
                quality.strengths.push('medium_confidence_location');
            } else if (sighting.confidence > 0) {
                quality.score += 5;
                quality.issues.push('low_confidence_location');
            }
        } else {
            quality.issues.push('not_geocoded');
        }

        // Date quality (15 points max)
        if (sighting.date && this.isValidDate(sighting.date)) {
            quality.score += 15;
            quality.strengths.push('valid_date');
        } else {
            quality.issues.push('invalid_or_missing_date');
        }

        // Location description quality (15 points max)
        if (sighting.locationDetails) {
            if (sighting.locationDetails.length > 50) {
                quality.score += 15;
                quality.strengths.push('detailed_location');
            } else if (sighting.locationDetails.length > 20) {
                quality.score += 10;
                quality.strengths.push('adequate_location');
            } else {
                quality.score += 5;
                quality.issues.push('brief_location');
            }
        } else {
            quality.issues.push('missing_location');
        }

        // Content quality (20 points max)
        if (sighting.observed) {
            if (sighting.observed.length > 200) {
                quality.score += 20;
                quality.strengths.push('detailed_description');
            } else if (sighting.observed.length > 100) {
                quality.score += 15;
                quality.strengths.push('adequate_description');
            } else if (sighting.observed.length > 50) {
                quality.score += 10;
                quality.strengths.push('brief_description');
            } else {
                quality.score += 5;
                quality.issues.push('very_brief_description');
            }
        } else {
            quality.issues.push('missing_description');
        }

        // Additional context (10 points max)
        if (sighting.nearestTown) {
            quality.score += 3;
            quality.strengths.push('has_nearest_town');
        }

        if (sighting.timeOfDay) {
            quality.score += 3;
            quality.strengths.push('has_time_of_day');
        }

        if (sighting.season) {
            quality.score += 2;
            quality.strengths.push('has_season');
        }

        if (sighting.classification) {
            quality.score += 2;
            quality.strengths.push('has_classification');
        }

        // Determine quality level
        if (quality.score >= 85) quality.level = 'excellent';
        else if (quality.score >= 70) quality.level = 'good';
        else if (quality.score >= 50) quality.level = 'fair';
        else quality.level = 'poor';

        return quality;
    }

    extractYear(dateString) {
        return extractYear(dateString);
    }

    /**
     * Prefer the report's own YEAR field over guessing from the date string.
     * BFRO writes free text there ("Early 1990's"), which the old four-digit
     * check discarded entirely.
     */
    resolveYear(sighting) {
        return extractYear(sighting.year) ?? extractYear(sighting.date);
    }

    isValidDate(dateString) {
        if (!dateString) return false;
        const date = new Date(dateString);
        return !isNaN(date.getTime());
    }

    calculateBoundingBox(features) {
        if (features.length === 0) return null;
        
        const coords = features.map(f => f.geometry.coordinates);
        const lngs = coords.map(c => c[0]);
        const lats = coords.map(c => c[1]);
        
        return [
            Math.min(...lngs), // west
            Math.min(...lats), // south
            Math.max(...lngs), // east
            Math.max(...lats)  // north
        ];
    }

    generateQualityReport(sightings) {
        const stats = {
            summary: {
                total_sightings: sightings.length,
                geocoded: 0,
                quality_distribution: { excellent: 0, good: 0, fair: 0, poor: 0 },
                temporal_coverage: {},
                spatial_coverage: {},
                geocoding_rate: "0.00"
            },
            details: {
                geocoding_services: {},
                confidence_distribution: {},
                common_issues: {},
                data_completeness: {
                    has_date: 0,
                    has_location_details: 0,
                    has_nearest_town: 0,
                    has_time_of_day: 0,
                    has_season: 0,
                    has_classification: 0
                }
            }
        };

        // Analyze each sighting
        sightings.forEach(sighting => {
            // Geocoding stats
            if (sighting.latitude && sighting.longitude) {
                stats.summary.geocoded++;
                
                const service = sighting.service || 'unknown';
                stats.details.geocoding_services[service] = (stats.details.geocoding_services[service] || 0) + 1;
                
                // Confidence distribution
                const confidence = sighting.confidence || 0;
                const confidenceBucket = confidence > 0.8 ? 'high' : confidence > 0.5 ? 'medium' : 'low';
                stats.details.confidence_distribution[confidenceBucket] = (stats.details.confidence_distribution[confidenceBucket] || 0) + 1;
            }

            // Quality assessment
            const quality = this.assessDataQuality(sighting);
            stats.summary.quality_distribution[quality.level]++;

            // Data completeness
            if (sighting.date) stats.details.data_completeness.has_date++;
            if (sighting.locationDetails) stats.details.data_completeness.has_location_details++;
            if (sighting.nearestTown) stats.details.data_completeness.has_nearest_town++;
            if (sighting.timeOfDay) stats.details.data_completeness.has_time_of_day++;
            if (sighting.season) stats.details.data_completeness.has_season++;
            if (sighting.classification) stats.details.data_completeness.has_classification++;

            // Track common issues
            quality.issues.forEach(issue => {
                stats.details.common_issues[issue] = (stats.details.common_issues[issue] || 0) + 1;
            });

            // Temporal coverage
            const year = this.extractYear(sighting.date);
            if (year) {
                stats.summary.temporal_coverage[year] = (stats.summary.temporal_coverage[year] || 0) + 1;
            }

            // Spatial coverage
            if (sighting.stateName) {
                stats.summary.spatial_coverage[sighting.stateName] = (stats.summary.spatial_coverage[sighting.stateName] || 0) + 1;
            }
        });

        stats.summary.geocoding_rate = (stats.summary.geocoded / sightings.length * 100).toFixed(2);

        return stats;
    }
}

module.exports = BFRODataManager;
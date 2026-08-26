const fs = require('fs').promises;
const path = require('path');

const { GEOCODING_FIELDS } = require('./geocoding-fields');

// A write that drops more than this fraction of the existing reports is treated
// as a mistake rather than an edit. The `test` command used to overwrite a
// 5,000-report database with ~100 Alaska reports through an unguarded write.
const SHRINK_THRESHOLD = 0.1;

class DatabaseShrinkError extends Error {
    constructor(existingCount, incomingCount) {
        super(
            `Refusing to overwrite database: ${existingCount} reports on disk, ` +
            `${incomingCount} incoming (a ${((1 - incomingCount / existingCount) * 100).toFixed(1)}% loss). ` +
            `Pass { allowShrink: true } if this is intentional.`
        );
        this.name = 'DatabaseShrinkError';
        this.existingCount = existingCount;
        this.incomingCount = incomingCount;
    }
}

function timestampSlug(date = new Date()) {
    return date.toISOString().slice(0, 19).replace(/:/g, '-');
}

class SightingsDatabase {
    constructor(dataDir) {
        this.dataDir = dataDir;
        this.file = path.join(dataDir, 'bfro_sightings.json');
    }

    async load() {
        try {
            return JSON.parse(await fs.readFile(this.file, 'utf8'));
        } catch (error) {
            if (error.code === 'ENOENT') return [];
            // A corrupt database must not read as an empty one — that would let
            // the next write replace real data with whatever is in memory.
            throw new Error(`Could not read ${this.file}: ${error.message}`);
        }
    }

    async count() {
        return (await this.load()).length;
    }

    async backup(reason = 'backup') {
        try {
            const target = path.join(
                this.dataDir,
                `bfro_sightings_${reason}_${timestampSlug()}.json`
            );
            await fs.copyFile(this.file, target);
            return target;
        } catch (error) {
            if (error.code === 'ENOENT') return null;
            throw error;
        }
    }

    /**
     * Write the database, backing up first and refusing destructive shrinks.
     *
     * @param {Array}  sightings
     * @param {object} options
     * @param {boolean} options.allowShrink  bypass the shrink guard
     * @param {string}  options.reason       label for the backup filename
     */
    async save(sightings, options = {}) {
        if (!Array.isArray(sightings)) {
            throw new TypeError('save() expects an array of sightings');
        }

        const existing = await this.load();

        if (!options.allowShrink && existing.length > 0) {
            const shrinkage = 1 - sightings.length / existing.length;
            if (shrinkage > SHRINK_THRESHOLD) {
                throw new DatabaseShrinkError(existing.length, sightings.length);
            }
        }

        const backupPath = existing.length > 0
            ? await this.backup(options.reason || 'backup')
            : null;

        await fs.writeFile(this.file, JSON.stringify(sightings, null, 2), 'utf8');

        return { path: this.file, count: sightings.length, backupPath };
    }

    /**
     * Merge reports into the database by id, keeping existing entries unless
     * `overwrite` is set. Used by scrapes so a partial run adds rather than
     * replaces.
     */
    async merge(incoming, options = {}) {
        const existing = await this.load();
        const byId = new Map(existing.map(report => [String(report.id), report]));

        let added = 0;
        let updated = 0;

        for (const report of incoming) {
            const id = String(report.id);

            if (!byId.has(id)) {
                byId.set(id, report);
                added++;
                continue;
            }

            if (!options.overwrite) continue;

            // A refresh takes the incoming record wholesale, then re-applies the
            // geocoding the scraper cannot produce. Spreading incoming over
            // existing instead would keep stale fields from an older parser and
            // would let the scraper's `geocoded: false` flip a geocoded report
            // while its coordinates survived.
            const previous = byId.get(id);
            const refreshed = { ...report };

            for (const field of GEOCODING_FIELDS) {
                if (previous[field] !== undefined) refreshed[field] = previous[field];
            }

            byId.set(id, refreshed);
            updated++;
        }

        const merged = Array.from(byId.values());
        const result = await this.save(merged, {
            allowShrink: true, // a merge can only grow or hold steady
            reason: options.reason || 'merge'
        });

        return { ...result, added, updated, total: merged.length };
    }
}

module.exports = { SightingsDatabase, DatabaseShrinkError, SHRINK_THRESHOLD };

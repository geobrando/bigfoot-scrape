/**
 * Rate-limited request queue with a real concurrency bound.
 *
 * The previous implementation incremented its in-flight counter *after* an
 * `await`, so the `active < maxConcurrent` check read a stale value and any
 * number of tasks could start at once. Here a slot is claimed synchronously in
 * `#pump()` before any awaiting happens.
 */
class RequestQueue {
    constructor(options = {}) {
        // `??` throughout: `|| ` would silently turn an explicit 0 into the default.
        this.maxConcurrent = options.maxConcurrent ?? 3;
        this.delay = options.delay ?? 2000;
        this.retryAttempts = options.retryAttempts ?? 3;
        this.retryBackoff = options.retryBackoff ?? 2000;
        this.onRetry = options.onRetry || (() => {});

        this.pending = [];
        this.active = 0;
        this.scheduledRetries = 0;
        this.lastStartedAt = 0;
    }

    get size() {
        return this.pending.length;
    }

    push(task) {
        return new Promise((resolve, reject) => {
            this.pending.push({ task, resolve, reject, attempt: 0 });
            this.#pump();
        });
    }

    #pump() {
        while (this.active < this.maxConcurrent && this.pending.length > 0) {
            const item = this.pending.shift();
            this.active++; // claimed synchronously — no await before this point
            this.#run(item);
        }
    }

    async #run(item) {
        try {
            await this.#throttle();
            item.resolve(await item.task());
        } catch (error) {
            if (item.attempt < this.retryAttempts) {
                item.attempt++;
                this.onRetry(error, item.attempt, this.retryAttempts);
                // Re-queue rather than recursing so the retry also waits its turn.
                // Counted so drain() cannot report empty while a retry is pending.
                this.scheduledRetries++;
                setTimeout(() => {
                    this.scheduledRetries--;
                    this.pending.push(item);
                    this.#pump();
                }, this.retryBackoff * item.attempt);
            } else {
                item.reject(error);
            }
        } finally {
            this.active--;
            this.#pump();
        }
    }

    // Spaces request *starts* at least `delay` apart across all workers.
    async #throttle() {
        const now = Date.now();
        const earliest = this.lastStartedAt + this.delay;
        const wait = Math.max(0, earliest - now);
        this.lastStartedAt = Math.max(now, earliest);
        if (wait > 0) {
            await new Promise(resolve => setTimeout(resolve, wait));
        }
    }

    /** Resolves once every queued and in-flight task has settled. */
    async drain() {
        while (this.active > 0 || this.pending.length > 0 || this.scheduledRetries > 0) {
            await new Promise(resolve => setTimeout(resolve, 50));
        }
    }
}

module.exports = { RequestQueue };

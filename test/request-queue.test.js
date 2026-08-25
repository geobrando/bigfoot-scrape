const test = require('node:test');
const assert = require('node:assert');

const { RequestQueue } = require('../lib/request-queue');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

test('runs tasks and resolves with their values', async () => {
    const queue = new RequestQueue({ delay: 0 });
    const results = await Promise.all([
        queue.push(async () => 'a'),
        queue.push(async () => 'b')
    ]);
    assert.deepEqual(results, ['a', 'b']);
});

// The old queue incremented its in-flight counter after an await, so this
// invariant did not hold and any number of requests could start at once.
test('never exceeds maxConcurrent in flight', async () => {
    const queue = new RequestQueue({ maxConcurrent: 3, delay: 0 });

    let inFlight = 0;
    let peak = 0;

    await Promise.all(
        Array.from({ length: 25 }, () =>
            queue.push(async () => {
                inFlight++;
                peak = Math.max(peak, inFlight);
                await sleep(5);
                inFlight--;
            })
        )
    );

    assert.ok(peak <= 3, `peak concurrency was ${peak}, expected at most 3`);
});

test('spaces request starts by the configured delay', async () => {
    const queue = new RequestQueue({ maxConcurrent: 1, delay: 40 });
    const starts = [];

    await Promise.all(
        Array.from({ length: 3 }, () => queue.push(async () => starts.push(Date.now())))
    );

    for (let i = 1; i < starts.length; i++) {
        const gap = starts[i] - starts[i - 1];
        assert.ok(gap >= 35, `gap ${gap}ms between requests, expected roughly 40ms`);
    }
});

test('retries a failing task and resolves once it succeeds', async () => {
    const queue = new RequestQueue({ delay: 0, retryAttempts: 3, retryBackoff: 5 });

    let attempts = 0;
    const value = await queue.push(async () => {
        attempts++;
        if (attempts < 3) throw new Error('transient');
        return 'recovered';
    });

    assert.equal(value, 'recovered');
    assert.equal(attempts, 3);
});

test('rejects after exhausting retries', async () => {
    const queue = new RequestQueue({ delay: 0, retryAttempts: 2, retryBackoff: 5 });

    let attempts = 0;
    await assert.rejects(
        () => queue.push(async () => {
            attempts++;
            throw new Error('permanent');
        }),
        /permanent/
    );

    assert.equal(attempts, 3, 'one initial attempt plus two retries');
});

test('one failing task does not block the rest of the queue', async () => {
    const queue = new RequestQueue({ delay: 0, retryAttempts: 0 });

    const settled = await Promise.allSettled([
        queue.push(async () => { throw new Error('boom'); }),
        queue.push(async () => 'ok')
    ]);

    assert.equal(settled[0].status, 'rejected');
    assert.equal(settled[1].status, 'fulfilled');
    assert.equal(settled[1].value, 'ok');
});

test('drain waits for pending retries, not just in-flight work', async () => {
    const queue = new RequestQueue({ delay: 0, retryAttempts: 2, retryBackoff: 20 });

    let done = false;
    let attempts = 0;

    queue.push(async () => {
        attempts++;
        if (attempts < 3) throw new Error('transient');
        done = true;
    }).catch(() => {});

    await queue.drain();
    assert.ok(done, 'drain returned while a retry was still scheduled');
});

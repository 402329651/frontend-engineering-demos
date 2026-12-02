import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSharedLoader, createView } from './core.mjs';

const flush = () => new Promise((resolve) => setImmediate(resolve));

function controlled() {
    const requests = [];
    const load = createSharedLoader((categoryId, identity) => new Promise((resolve, reject) => {
        requests.push({ categoryId, identity, resolve, reject });
    }));
    return { load, requests };
}

test('same category and identity share one pending Promise, then release success', async () => {
    const { load, requests } = controlled();
    const first = load('A', 'reader-1');
    assert.equal(first, load('A', 'reader-1'));
    await flush();
    assert.equal(requests.length, 1);
    requests[0].resolve(['A item']);
    assert.deepEqual(await first, ['A item']);
    const next = load('A', 'reader-1');
    assert.notEqual(next, first);
    await flush();
    assert.equal(requests.length, 2);
    requests[1].resolve([]);
    await next;
});

test('failure releases a task so the next call can retry', async () => {
    const { load, requests } = controlled();
    const first = load('A', 'reader-1');
    const rejected = assert.rejects(first, /failed/);
    await flush();
    requests[0].reject(new Error('failed'));
    await rejected;
    const next = load('A', 'reader-1');
    await flush();
    assert.equal(requests.length, 2);
    requests[1].resolve(['retry']);
    assert.deepEqual(await next, ['retry']);
});

test('synchronous loader throws become rejected Promises and do not remain cached', async () => {
    let calls = 0;
    const load = createSharedLoader(() => { calls += 1; throw new Error('sync'); });
    await assert.rejects(load('A', 'reader-1'), /sync/);
    await assert.rejects(load('A', 'reader-1'), /sync/);
    assert.equal(calls, 2);
});

test('different identities or categories do not share pending work', async () => {
    const { load, requests } = controlled();
    const tasks = [load('A', 'reader-1'), load('A', 'reader-2'), load('B', 'reader-1')];
    await flush();
    assert.equal(requests.length, 3);
    requests.forEach((request) => request.resolve([]));
    await Promise.all(tasks);
});

test('late A success cannot replace successful B', async () => {
    const { load, requests } = controlled();
    const view = createView(load, () => {});
    view.select('A', 'reader-1');
    view.select('B', 'reader-1');
    await flush();
    requests[1].resolve(['B item']);
    await flush();
    requests[0].resolve(['A item']);
    await flush();
    assert.equal(view.snapshot().status, 'ready');
    assert.deepEqual(view.snapshot().items, ['B item']);
});

test('late A failure cannot replace successful B', async () => {
    const { load, requests } = controlled();
    const view = createView(load, () => {});
    view.select('A', 'reader-1');
    view.select('B', 'reader-1');
    await flush();
    requests[1].resolve(['B item']);
    await flush();
    requests[0].reject(new Error('old error'));
    await flush();
    assert.equal(view.snapshot().status, 'ready');
    assert.equal(view.snapshot().error, '');
});

test('old task completion does not stop the current loading state', async () => {
    const { load, requests } = controlled();
    const view = createView(load, () => {});
    view.select('A', 'reader-1');
    view.select('B', 'reader-1');
    await flush();
    requests[0].resolve(['A item']);
    await flush();
    assert.equal(view.snapshot().status, 'loading');
    assert.deepEqual(view.snapshot().items, []);
    requests[1].resolve(['B item']);
    await flush();
});

test('a selection change hides already completed old data immediately', async () => {
    const { load, requests } = controlled();
    const view = createView(load, () => {});
    view.select('A', 'reader-1');
    await flush();
    requests[0].resolve(['A item']);
    await flush();
    view.select('B', 'reader-1');
    assert.equal(view.snapshot().status, 'loading');
    assert.deepEqual(view.snapshot().items, []);
    await flush();
    requests[1].resolve([]);
    await flush();
    assert.equal(view.snapshot().status, 'ready');
    assert.deepEqual(view.snapshot().items, []);
});

test('retry after failure creates new work and can recover', async () => {
    const { load, requests } = controlled();
    const view = createView(load, () => {});
    view.select('A', 'reader-1');
    await flush();
    requests[0].reject(new Error('failed'));
    await flush();
    assert.equal(view.snapshot().status, 'error');
    view.retry();
    assert.equal(view.snapshot().status, 'loading');
    await flush();
    requests[1].resolve(['recovered']);
    await flush();
    assert.deepEqual(view.snapshot().items, ['recovered']);
});

test('retry while pending reuses the same underlying request', async () => {
    const { load, requests } = controlled();
    const view = createView(load, () => {});
    view.select('A', 'reader-1');
    view.retry();
    await flush();
    assert.equal(requests.length, 1);
    requests[0].resolve(['A item']);
    await flush();
    assert.equal(view.snapshot().attempt, 1);
    assert.deepEqual(view.snapshot().items, ['A item']);
});

test('identity change hides old data and rejects old identity results', async () => {
    const { load, requests } = controlled();
    const view = createView(load, () => {});
    view.select('A', 'reader-1');
    view.select('A', 'reader-2');
    await flush();
    requests[1].resolve(['reader-2 item']);
    await flush();
    requests[0].resolve(['reader-1 item']);
    await flush();
    assert.equal(view.snapshot().identity, 'reader-2');
    assert.deepEqual(view.snapshot().items, ['reader-2 item']);
});

test('disposing one consumer does not cancel another consumer sharing the task', async () => {
    const { load, requests } = controlled();
    const firstUpdates = [];
    const first = createView(load, (value) => firstUpdates.push(value));
    const second = createView(load, () => {});
    first.select('A', 'reader-1');
    second.select('A', 'reader-1');
    first.dispose();
    const before = firstUpdates.length;
    await flush();
    assert.equal(requests.length, 1);
    requests[0].resolve(['shared']);
    await flush();
    assert.equal(firstUpdates.length, before);
    assert.deepEqual(second.snapshot().items, ['shared']);
});

test('A to B to A can reuse the still-pending A under the documented policy', async () => {
    const { load, requests } = controlled();
    const view = createView(load, () => {});
    view.select('A', 'reader-1');
    view.select('B', 'reader-1');
    view.select('A', 'reader-1');
    await flush();
    assert.equal(requests.length, 2);
    requests[0].resolve(['A shared']);
    await flush();
    requests[1].resolve(['B late']);
    await flush();
    assert.deepEqual(view.snapshot().items, ['A shared']);
});

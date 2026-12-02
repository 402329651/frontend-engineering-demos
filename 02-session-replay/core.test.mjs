import test from 'node:test';
import assert from 'node:assert/strict';
import { createSessionClient, failure } from './core.mjs';
import { runScenario } from './scenarios.mjs';

const oldSession = { subject: 'A', credential: 'demo-old' };
const newSession = { subject: 'A', credential: 'demo-new' };
const read = { kind: 'safe-read', resource: 'records' };
const expired = () => failure('SESSION_EXPIRED', 'expired');

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((onResolve, onReject) => { resolve = onResolve; reject = onReject; });
    return { promise, resolve, reject };
}

function setup(send, renew = async () => newSession) {
    return createSessionClient({ initialSession: oldSession, send, renew });
}

test('normal success sends once without renewal', async () => {
    let sends = 0;
    const client = setup(async () => { sends += 1; return 'ok'; }, () => assert.fail('unexpected renewal'));
    assert.equal(await client.request(read), 'ok');
    assert.equal(sends, 1);
});

test('safe read uses restored credentials and at most one replay', async () => {
    const sent = [];
    const client = setup(async (config) => {
        sent.push(config);
        if (config.attempt === 0) throw expired();
        return 'ok';
    });
    assert.equal(await client.request(read), 'ok');
    assert.deepEqual(sent.map(({ session, attempt }) => [session.credential, attempt]), [['demo-old', 0], ['demo-new', 1]]);
});

test('concurrent reads share one renewal', async () => {
    const { counts, results } = await runScenario('parallel');
    assert.deepEqual(counts, { sends: 6, renewals: 1, reads: 3, writes: 0, naiveWrites: 0 });
    assert.ok(results.every((result) => result.status === 'fulfilled'));
});

test('a replay expiry does not recurse', async () => {
    const { counts, results } = await runScenario('exhausted');
    assert.equal(counts.sends, 2);
    assert.equal(counts.renewals, 1);
    assert.equal(results[0].reason.code, 'SESSION_EXPIRED');
});

test('write result unknown preserves one actual execution; naive comparison creates two', async () => {
    const { counts, results } = await runScenario('unknown');
    assert.equal(counts.sends, 1);
    assert.equal(counts.writes, 1);
    assert.equal(counts.naiveWrites, 2);
    assert.equal(counts.renewals, 0);
    assert.equal(results[0].reason.code, 'RESULT_UNKNOWN');
});

test('explicit write expiry is also not replayed', async () => {
    let sends = 0;
    const client = setup(() => { sends += 1; throw expired(); }, () => assert.fail('write renewal not part of model'));
    await assert.rejects(client.request({ ...read, kind: 'write' }), { code: 'SESSION_EXPIRED' });
    assert.equal(sends, 1);
});

test('network error and permission refusal are not classified as expiry', async () => {
    for (const code of ['NETWORK_ERROR', 'FORBIDDEN']) {
        const client = setup(() => { throw failure(code, code); }, () => assert.fail('unexpected renewal'));
        await assert.rejects(client.request(read), { code });
    }
});

test('renewal failure settles all waiters', async () => {
    const { counts, results } = await runScenario('failed');
    assert.equal(counts.renewals, 1);
    assert.equal(counts.sends, 3);
    assert.ok(results.every((result) => result.status === 'rejected' && result.reason.code === 'RENEWAL_FAILED'));
});

test('failed renewal is released for a later explicit request', async () => {
    let renewals = 0;
    const client = setup(async ({ attempt }) => { if (!attempt) throw expired(); return 'ok'; }, async () => {
        renewals += 1;
        if (renewals === 1) throw failure('RENEWAL_FAILED', 'failed');
        return newSession;
    });
    await assert.rejects(client.request(read), { code: 'RENEWAL_FAILED' });
    assert.equal(await client.request(read), 'ok');
    assert.equal(renewals, 2);
});

test('late expiry reuses the already restored session', async () => {
    const delayed = deferred();
    let first = true;
    let renewals = 0;
    const client = setup(async ({ attempt }) => {
        if (!attempt && first) { first = false; return delayed.promise; }
        if (!attempt) throw expired();
        return 'ok';
    }, async () => { renewals += 1; return newSession; });
    const late = client.request(read);
    assert.equal(await client.request(read), 'ok');
    delayed.reject(expired());
    assert.equal(await late, 'ok');
    assert.equal(renewals, 1);
});

test('switch during renewal rejects the old task and retains B', async () => {
    const { counts, results, subject } = await runScenario('switched');
    assert.equal(subject, '演示用户B');
    assert.equal(counts.sends, 1);
    assert.equal(results[0].reason.code, 'IDENTITY_CHANGED');
});

test('switch before the scheduled renewal starts avoids renewing the old identity', async () => {
    const client = setup(() => { throw expired(); }, () => assert.fail('old identity must not renew'));
    const task = client.request(read);
    client.replaceSession({ subject: 'B', credential: 'demo-b' });
    await assert.rejects(task, { code: 'IDENTITY_CHANGED' });
    assert.equal(client.readSession().subject, 'B');
});

test('late success is rejected after logout or switching A to B to A', async () => {
    for (const change of ['logout', 'ABA']) {
        const delayed = deferred();
        const client = setup(() => delayed.promise);
        const task = client.request(read);
        if (change === 'logout') client.replaceSession(null);
        else {
            client.replaceSession({ subject: 'B', credential: 'demo-b' });
            client.replaceSession(oldSession);
        }
        delayed.resolve('old data');
        await assert.rejects(task, { code: 'IDENTITY_CHANGED' });
    }
});

test('identity switch during replay rejects even a successful replay', async () => {
    const replayStarted = deferred();
    const delayed = deferred();
    const client = setup(async ({ attempt }) => {
        if (!attempt) throw expired();
        replayStarted.resolve();
        return delayed.promise;
    });
    const task = client.request(read);
    await replayStarted.promise;
    client.replaceSession({ subject: 'B', credential: 'demo-b' });
    delayed.resolve('old data');
    await assert.rejects(task, { code: 'IDENTITY_CHANGED' });
});

test('renewal must return valid, new credentials for the same subject', async () => {
    for (const restored of [null, { subject: 'A' }, { subject: 'B', credential: 'demo-b' }, oldSession]) {
        const client = setup(() => { throw expired(); }, async () => restored);
        await assert.rejects(client.request(read), (error) => ['INVALID_SESSION', 'INVALID_RENEWAL'].includes(error.code));
        assert.deepEqual(client.readSession(), oldSession);
    }
});

test('missing operation contract and logged out state fail before sending', async () => {
    const client = setup(() => assert.fail('unexpected send'));
    await assert.rejects(client.request({ kind: 'GET', resource: 'records' }), { code: 'INVALID_OPERATION' });
    client.replaceSession(null);
    await assert.rejects(client.request(read), { code: 'IDENTITY_CHANGED' });
});

test('caller mutation cannot change an in-flight read into a different operation', async () => {
    const delayed = deferred();
    const sent = [];
    const client = setup(async (config) => {
        sent.push(config);
        if (!config.attempt) return delayed.promise;
        return 'ok';
    });
    const command = { ...read };
    const task = client.request(command);
    command.kind = 'write';
    command.resource = 'different-records';
    delayed.reject(expired());
    assert.equal(await task, 'ok');
    assert.deepEqual(sent.map(({ kind, resource }) => [kind, resource]), [['safe-read', 'records'], ['safe-read', 'records']]);
});

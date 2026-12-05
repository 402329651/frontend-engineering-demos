import test from 'node:test';
import assert from 'node:assert/strict';
import { createChallengeFlow } from './core.mjs';

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((accept, fail) => { resolve = accept; reject = fail; });
    return { promise, resolve, reject };
}

function setup(overrides = {}) {
    const calls = [];
    const released = [];
    let created = 0;
    let clock = 0;
    const api = {
        loadImage: async (id) => { calls.push(['image', id]); return new Blob(['demo']); },
        loadProof: async (id) => { calls.push(['proof', id]); return `opaque-${id}`; },
        sendSms: async (payload) => { calls.push(['sms', payload]); return { accepted: true, retryAfterSeconds: 60 }; },
        ...overrides,
    };
    const flow = createChallengeFlow({
        api, phone: '13800000000', now: () => clock,
        urls: { createObjectURL: () => `blob:demo-${++created}`, revokeObjectURL: (url) => released.push(url) },
    });
    return { flow, calls, released, created: () => created, tick: (value) => { clock += value; } };
}

test('图片与参数顺序读取，短信使用同一轮快照', async () => {
    const { flow, calls } = setup();
    await flow.refresh();
    assert.deepEqual(await flow.send('A123'), { kind: 'sent' });
    assert.deepEqual(calls.slice(0, 2), [['image', 'demo-login-1'], ['proof', 'demo-login-1']]);
    assert.deepEqual(calls[2][1], {
        phone: '13800000000', mode: 'login', answer: 'A123',
        challengeId: 'demo-login-1', proof: 'opaque-demo-login-1',
    });
    assert.equal(flow.snapshot().remaining, 60);
});

test('加载期间不可发送，不能只看有无图片地址', async () => {
    const waiting = deferred();
    const { flow, calls } = setup({ loadProof: () => waiting.promise });
    const task = flow.refresh();
    await Promise.resolve();
    assert.equal((await flow.send('A123')).kind, 'invalid');
    assert.equal(calls.some(([type]) => type === 'sms'), false);
    waiting.resolve('opaque');
    await task;
});

test('B 先完成，A 迟到成功不能覆盖', async () => {
    const old = deferred();
    const { flow, created } = setup({ loadImage: (id) => id.endsWith('-1') ? old.promise : new Blob(['B']) });
    const first = flow.refresh();
    await flow.refresh();
    old.resolve(new Blob(['A']));
    assert.equal((await first).kind, 'stale');
    assert.equal(flow.snapshot().challenge.id, 'demo-login-2');
    assert.equal(created(), 1);
});

test('旧参数迟到错误不终止 B 的 loading', async () => {
    const old = deferred();
    const next = deferred();
    const { flow } = setup({ loadProof: (id) => id.endsWith('-1') ? old.promise : next.promise });
    const first = flow.refresh();
    await Promise.resolve();
    const second = flow.refresh();
    old.reject(new Error('旧错误'));
    await first;
    assert.equal(flow.snapshot().captchaStatus, 'loading');
    assert.equal(flow.snapshot().captchaError, '');
    next.resolve('opaque-B');
    await second;
    assert.equal(flow.snapshot().captchaStatus, 'ready');
});

test('刷新立刻清空并释放旧挑战', async () => {
    const { flow, released } = setup();
    await flow.refresh();
    const task = flow.refresh();
    assert.equal(flow.snapshot().challenge, null);
    assert.equal(flow.snapshot().captchaStatus, 'loading');
    assert.deepEqual(released, ['blob:demo-1']);
    await task;
});

test('参数失败不创建半套 Blob URL', async () => {
    const { flow, created } = setup({ loadProof: async () => { throw new Error('参数失败'); } });
    assert.equal((await flow.refresh()).kind, 'failed');
    assert.equal(created(), 0);
    assert.equal(flow.snapshot().challenge, null);
});

test('不接受缺失参数或非 Blob 图片', async () => {
    for (const overrides of [{ loadImage: async () => null }, { loadProof: async () => '' }]) {
        const { flow } = setup(overrides);
        assert.equal((await flow.refresh()).kind, 'failed');
        assert.equal(flow.snapshot().captchaStatus, 'error');
    }
});

test('图片失败后可重新刷新，不缓存失败', async () => {
    let attempts = 0;
    const { flow } = setup({ loadImage: async () => {
        if (++attempts === 1) throw new Error('离线');
        return new Blob(['ok']);
    } });
    await flow.refresh();
    assert.equal((await flow.refresh()).kind, 'ready');
});

test('明确业务失败不倒计时，也不会永远 sending', async () => {
    const { flow } = setup({ sendSms: async () => ({ accepted: false, message: '请稍后再试' }) });
    await flow.refresh();
    assert.equal((await flow.send('A123')).kind, 'failed');
    assert.equal(flow.snapshot().remaining, 0);
    assert.equal(flow.snapshot().sending, false);
    assert.equal(flow.snapshot().smsError, '请稍后再试');
});

test('网络失败与不完整确认均为未知，不自动重发', async () => {
    for (const response of [null, { accepted: true }, { accepted: true, retryAfterSeconds: -1 }, 'throw']) {
        let count = 0;
        const { flow } = setup({ sendSms: async () => {
            count += 1;
            if (response === 'throw') throw new Error('连接断开');
            return response;
        } });
        await flow.refresh();
        assert.equal((await flow.send('A123')).kind, 'unknown');
        assert.equal(flow.snapshot().remaining, 0);
        assert.equal(flow.snapshot().sending, false);
        assert.equal(count, 1);
    }
});

test('同步锁阻止同一轮重复点击，并在发送期间拒绝刷新', async () => {
    const waiting = deferred();
    const { flow } = setup({ sendSms: () => waiting.promise });
    await flow.refresh();
    const task = flow.send('A123');
    assert.equal((await flow.send('A123')).kind, 'blocked');
    assert.equal((await flow.refresh()).kind, 'blocked');
    assert.equal(flow.snapshot().revision, 1);
    waiting.resolve({ accepted: true, retryAfterSeconds: 60 });
    await task;
});

test('刷新图片不能清掉同一手机号的已知冷却期', async () => {
    const { flow, tick } = setup();
    await flow.refresh();
    await flow.send('A123');
    await flow.refresh();
    assert.equal((await flow.send('A123')).kind, 'blocked');
    tick(59001);
    assert.equal(flow.snapshot().remaining, 1);
    tick(999);
    assert.equal(flow.snapshot().remaining, 0);
    assert.equal((await flow.send('A123')).kind, 'sent');
});

test('清理幂等，卸载后迟到图片不创建 URL', async () => {
    const waiting = deferred();
    const { flow, created, released } = setup({ loadImage: () => waiting.promise });
    const task = flow.refresh();
    flow.dispose();
    flow.dispose();
    waiting.resolve(new Blob(['old']));
    assert.equal((await task).kind, 'stale');
    assert.equal(created(), 0);
    assert.deepEqual(released, []);
    assert.equal((await flow.refresh()).kind, 'blocked');
});

test('已有 URL 清理一次，迟到短信成功不恢复卸载视图', async () => {
    const waiting = deferred();
    const { flow, released } = setup({ sendSms: () => waiting.promise });
    await flow.refresh();
    const task = flow.send('A123');
    flow.dispose();
    const before = flow.snapshot();
    waiting.resolve({ accepted: true, retryAfterSeconds: 60 });
    assert.equal((await task).kind, 'stale');
    flow.dispose();
    assert.deepEqual(flow.snapshot(), before);
    assert.deepEqual(released, ['blob:demo-1']);
});

test('卸载后迟到短信失败不写错误', async () => {
    const waiting = deferred();
    const { flow } = setup({ sendSms: () => waiting.promise });
    await flow.refresh();
    const task = flow.send('A123');
    flow.dispose();
    waiting.reject(new Error('late'));
    assert.equal((await task).kind, 'stale');
    assert.equal(flow.snapshot().smsError, '');
});

test('格式错误不调用短信适配层，快照不允许外部修改', async () => {
    const { flow, calls } = setup();
    await flow.refresh();
    for (const answer of ['', '123', '<bad>']) assert.equal((await flow.send(answer)).kind, 'invalid');
    assert.equal(calls.some(([type]) => type === 'sms'), false);
    assert.throws(() => { flow.snapshot().challenge.id = 'changed'; }, TypeError);
    assert.throws(() => createChallengeFlow({ api: {}, phone: 'bad' }), TypeError);
});

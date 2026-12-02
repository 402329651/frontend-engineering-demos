import assert from 'node:assert/strict';
import test from 'node:test';
import { createIdentityView, entryHint, isLoggedIn } from './core.mjs';

const account = (subject = 'reader-A', token = 'fake-A-1') => ({ kind: 'user', subject, token });
const visitor = () => ({ kind: 'visitor', subject: 'guest-demo', token: 'fake-guest' });

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((onResolve, onReject) => { resolve = onResolve; reject = onReject; });
    return { promise, resolve, reject };
}

function setup() {
    const model = createIdentityView();
    model.selectMajor('星图设计');
    model.replaceSession(account());
    return model;
}

test('游客有 token 仍不是正式登录；空会话同样不是', () => {
    assert.equal(isLoggedIn(visitor()), false);
    assert.equal(isLoggedIn(null), false);
    assert.equal(isLoggedIn(account()), true);
});

test('入口提示区分未登录、权限未知、拒绝与可展示', () => {
    assert.equal(entryHint(visitor(), 'allowed'), 'login-required');
    assert.equal(entryHint(account(), 'unknown'), 'permission-unknown');
    assert.equal(entryHint(account(), undefined), 'permission-unknown');
    assert.equal(entryHint(account(), 'denied'), 'forbidden');
    assert.equal(entryHint(account(), 'allowed'), 'show-entry');
});

test('游客不能从本模型调用我的记录读取', async () => {
    const model = setup();
    model.replaceSession(visitor());
    let calls = 0;
    await assert.rejects(model.loadMine(() => { calls++; }), /LOGIN_REQUIRED/);
    assert.equal(calls, 0);
    assert.equal(model.read().view.status, 'idle');
});

test('必须选择有效专业才能读取', async () => {
    const model = createIdentityView();
    model.replaceSession(account());
    await assert.rejects(model.loadMine(async () => []), /MAJOR_REQUIRED/);
    for (const value of ['', '   ', 1, {}]) assert.throws(() => model.selectMajor(value), /INVALID_MAJOR/);
});

test('当前请求成功，参数取发出时身份与专业', async () => {
    const model = setup();
    const result = await model.loadMine(async ({ session, major }) => {
        assert.equal(session.subject, 'reader-A');
        assert.equal(major, '星图设计');
        return ['A 的星图记录'];
    });
    assert.equal(result, 'ready');
    assert.deepEqual(model.read().view.items, ['A 的星图记录']);
});

test('退出立即清视图，保留非敏感专业偏好', async () => {
    const model = setup();
    await model.loadMine(async () => ['私有记录']);
    const before = model.read().epoch;
    model.replaceSession(null);
    assert.equal(model.read().session, null);
    assert.equal(model.read().epoch, before + 1);
    assert.equal(model.read().major, '星图设计');
    assert.deepEqual(model.read().view.items, []);
    assert.equal(model.read().view.status, 'idle');
});

test('退出后迟到成功不能恢复私有数据', async () => {
    const model = setup();
    const pending = deferred();
    const task = model.loadMine(() => pending.promise);
    model.replaceSession(null);
    model.replaceSession(visitor());
    pending.resolve(['旧 A 私有记录']);
    assert.equal(await task, 'stale');
    assert.equal(model.read().session.kind, 'visitor');
    assert.deepEqual(model.read().view.items, []);
});

test('切到 B 后，A 成功不覆盖 B 的结果', async () => {
    const model = setup();
    const pending = deferred();
    const task = model.loadMine(() => pending.promise);
    model.replaceSession(account('reader-B', 'fake-B'));
    await model.loadMine(async () => ['B 的记录']);
    pending.resolve(['A 的记录']);
    assert.equal(await task, 'stale');
    assert.deepEqual(model.read().view.items, ['B 的记录']);
});

test('旧错误不覆盖 B 的加载态，也不执行无条件 finally 收尾', async () => {
    const model = setup();
    const old = deferred();
    const current = deferred();
    const oldTask = model.loadMine(() => old.promise);
    model.replaceSession(account('reader-B', 'fake-B'));
    const currentTask = model.loadMine(() => current.promise);
    old.reject(new Error('旧错误'));
    assert.equal(await oldTask, 'stale');
    assert.equal(model.read().view.status, 'loading');
    current.resolve(['B']);
    await currentTask;
    assert.equal(model.read().view.status, 'ready');
});

test('A → B → A 后，第一次 A 的结果依然过期', async () => {
    const model = setup();
    const pending = deferred();
    const task = model.loadMine(() => pending.promise);
    model.replaceSession(account('reader-B', 'fake-B'));
    model.replaceSession(account());
    pending.resolve(['第一轮 A']);
    assert.equal(await task, 'stale');
    assert.deepEqual(model.read().view.items, []);
});

test('显式重新登录同账号也让上一轮任务失效', async () => {
    const model = setup();
    const pending = deferred();
    const task = model.loadMine(() => pending.promise);
    model.replaceSession(account());
    pending.resolve(['旧轮']);
    assert.equal(await task, 'stale');
});

test('同身份自动续期保留代次与当前读取', async () => {
    const model = setup();
    const pending = deferred();
    const task = model.loadMine(() => pending.promise);
    const before = model.read();
    assert.equal(model.renew(before.session, account('reader-A', 'fake-A-2')), true);
    assert.equal(model.read().epoch, before.epoch);
    assert.equal(model.read().view.status, 'loading');
    pending.resolve(['同轮记录']);
    assert.equal(await task, 'ready');
    assert.equal(model.read().session.token, 'fake-A-2');
});

test('旧续期既不能覆盖 B，也不能覆盖更新的凭证', () => {
    const model = setup();
    const old = model.read().session;
    model.renew(old, account('reader-A', 'fake-A-2'));
    assert.equal(model.renew(old, account('reader-A', 'fake-A-late')), false);
    model.replaceSession(account('reader-B', 'fake-B'));
    assert.equal(model.renew(old, account()), false);
    assert.equal(model.read().session.subject, 'reader-B');
});

test('自动续期不允许更换账号或身份类型', () => {
    const model = setup();
    const before = model.read().session;
    assert.throws(() => model.renew(before, account('reader-B', 'fake-B')), /IDENTITY_CHANGED/);
    assert.throws(() => model.renew(before, visitor()), /IDENTITY_CHANGED/);
    assert.equal(model.read().session, before);
});

test('切换专业立即清除旧视图，迟到响应无效', async () => {
    const model = setup();
    const pending = deferred();
    const task = model.loadMine(() => pending.promise);
    const before = model.read().epoch;
    model.selectMajor('海风摄影');
    pending.resolve(['星图记录']);
    assert.equal(await task, 'stale');
    assert.equal(model.read().epoch, before);
    assert.deepEqual(model.read().view.items, []);
});

test('同一身份同一专业连续读取，后一次才有展示权', async () => {
    const model = setup();
    const pending = deferred();
    const task = model.loadMine(() => pending.promise);
    await model.loadMine(async () => ['较新结果']);
    pending.resolve(['较旧结果']);
    assert.equal(await task, 'stale');
    assert.deepEqual(model.read().view.items, ['较新结果']);
});

test('权限拒绝是当前错误，不自动退出、不自动降级游客或重试', async () => {
    const model = setup();
    let calls = 0;
    const result = await model.loadMine(async () => { calls++; throw new Error('FORBIDDEN'); });
    assert.equal(result, 'error');
    assert.equal(model.read().view.status, 'error');
    assert.equal(model.read().session.kind, 'user');
    assert.equal(calls, 1);
    await model.loadMine(async () => []);
    assert.equal(model.read().view.status, 'ready');
});

test('错误和畸形结果不能冒充成功空列表', async () => {
    const model = setup();
    for (const value of [null, {}, [1]]) {
        assert.equal(await model.loadMine(async () => value), 'error');
        assert.equal(model.read().view.status, 'error');
    }
    assert.equal(await model.loadMine(() => { throw new Error('同步异常'); }), 'error');
    await assert.rejects(model.loadMine(null), /INVALID_FETCHER/);
});

test('会话输入验证失败不会破坏当前状态', () => {
    const model = setup();
    const before = model.read();
    for (const value of [undefined, {}, { ...account(), kind: 'admin' }, { ...account(), token: ' ' }]) {
        assert.throws(() => model.replaceSession(value), /INVALID_SESSION/);
    }
    assert.equal(model.read().session, before.session);
    assert.equal(model.read().epoch, before.epoch);
});

test('外部对象修改不能偷偷改变身份或已接受的数组', async () => {
    const model = setup();
    const input = account();
    model.replaceSession(input);
    input.subject = 'reader-B';
    const items = ['A'];
    await model.loadMine(async () => items);
    items.push('外部追加');
    assert.equal(model.read().session.subject, 'reader-A');
    assert.deepEqual(model.read().view.items, ['A']);
    assert.throws(() => { model.read().session.kind = 'visitor'; }, TypeError);
    assert.throws(() => model.read().view.items.push('篡改'), TypeError);
});

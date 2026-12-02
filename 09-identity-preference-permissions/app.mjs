import { createIdentityView, entryHint, isLoggedIn } from './core.mjs';

const account = (subject = 'reader-A', token = 'fake-A-1') => ({ kind: 'user', subject, token });
const visitor = () => ({ kind: 'visitor', subject: 'guest-demo', token: 'fake-guest' });
const scenarios = [
    ['visitor', '游客也有 token'],
    ['logout', '退出后旧成功迟到'],
    ['switch', '换到 B，A 才返回'],
    ['old-error', '旧错误不能结束 B 加载'],
    ['renew', '同身份自动续期'],
    ['denied', '已登录但权限拒绝'],
];

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((onResolve, onReject) => { resolve = onResolve; reject = onReject; });
    return { promise, resolve, reject };
}

function paint(model) {
    const { session, major, view } = model.read();
    document.querySelector('#identity').textContent = session ? `${session.kind} / ${session.subject}` : '无会话';
    document.querySelector('#logged-in').textContent = isLoggedIn(session) ? '是' : '否';
    document.querySelector('#major').textContent = major ?? '未选择';
    document.querySelector('#status').textContent = view.status;
    document.querySelector('#items').textContent = view.items.join('；') || view.error || '无私有记录';
}

async function runScenario(name) {
    const model = createIdentityView();
    model.selectMajor('星图设计');
    model.replaceSession(account());
    const events = [];
    const add = (message) => events.push(message);
    if (name === 'visitor') {
        model.replaceSession(visitor());
        add('游客持有虚构 token，但 kind 是 visitor。');
        add(`正式功能入口提示：${entryHint(model.read().session, 'allowed')}。`);
        try { await model.loadMine(async () => ['不应读取']); } catch (error) { add(`我的记录读取被本地前置条件拦下：${error.message}。`); }
    } else if (name === 'logout') {
        await model.loadMine(async () => ['A 的旧记录']);
        const pending = deferred();
        const task = model.loadMine(() => pending.promise);
        model.replaceSession(null);
        add(`退出同步清空：记录 ${model.read().view.items.length} 条，状态 idle；偏好仍是星图设计。`);
        model.replaceSession(visitor());
        pending.resolve(['迟到的 A 私有记录']);
        add(`游客会话建立后，旧响应处理结果：${await task}，不恢复 A。`);
    } else if (name === 'switch') {
        const pending = deferred();
        const task = model.loadMine(() => pending.promise);
        model.replaceSession(account('reader-B', 'fake-B'));
        add('显式切到 B，身份代次变化，先清空 A 的记录。');
        await model.loadMine(async () => ['B 的星图记录']);
        pending.resolve(['A 的星图记录']);
        add(`B 已显示，再放行 A 的成功：${await task}。`);
    } else if (name === 'old-error') {
        const old = deferred();
        const current = deferred();
        const oldTask = model.loadMine(() => old.promise);
        model.replaceSession(account('reader-B', 'fake-B'));
        const currentTask = model.loadMine(() => current.promise);
        old.reject(new Error('旧 A 错误'));
        add(`A 错误：${await oldTask}；此时 B 状态仍是 ${model.read().view.status}。`);
        current.resolve(['B 的星图记录']);
        await currentTask;
        add('B 自己完成后，状态才变为 ready。');
    } else if (name === 'renew') {
        const pending = deferred();
        const task = model.loadMine(() => pending.promise);
        const before = model.read();
        model.renew(before.session, account('reader-A', 'fake-A-2'));
        add(`可信适配层确认同身份续期，代次 ${before.epoch} → ${model.read().epoch}，不清空或另发读取。`);
        pending.resolve(['A 的同轮记录']);
        add(`原读取完成：${await task}；假凭证更新，但业务身份未变。`);
    } else if (name === 'denied') {
        add(`旧入口提示为 ${entryHint(model.read().session, 'allowed')}，不保证实际执行有权限。`);
        await model.loadMine(async () => { throw new Error('FORBIDDEN'); });
        add('假服务本次拒绝访问：保持正式身份，展示错误，不降级游客、不重试。');
    }
    paint(model);
    document.querySelector('#events').replaceChildren(...events.map((message) => {
        const item = document.createElement('li');
        item.textContent = message;
        return item;
    }));
    document.querySelector('#summary').textContent = `已完成：${scenarios.find(([key]) => key === name)[1]}。这是假任务结果，不是线上安全验收。`;
    document.body.dataset.scenario = name;
}

for (const [name, title] of scenarios) {
    const button = document.createElement('button');
    button.textContent = title;
    button.type = 'button';
    button.dataset.scenario = name;
    button.setAttribute('aria-pressed', 'false');
    button.addEventListener('click', async () => {
        const buttons = [...document.querySelectorAll('nav button')];
        buttons.forEach((item) => { item.disabled = true; item.setAttribute('aria-pressed', String(item === button)); });
        try { await runScenario(name); } catch { document.querySelector('#summary').textContent = '演示执行失败，请刷新后重试。'; }
        finally { buttons.forEach((item) => { item.disabled = false; }); }
    });
    document.querySelector('#scenarios').append(button);
}

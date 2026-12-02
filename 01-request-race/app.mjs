import { createSharedLoader, createView } from './core.mjs';

const byId = (id) => document.getElementById(id);
const requests = [];
let selected = '';
let unsafe = { status: 'idle', items: [], error: '' };

function renderState(id, state) {
    const labels = { idle: '尚未加载', loading: '加载中', ready: '成功', error: '失败' };
    byId(id).textContent = `状态：${labels[state.status]}\n内容：${state.items.length ? state.items.join('、') : '无'}\n错误：${state.error || '无'}`;
}

function renderRequests() {
    byId('requests').replaceChildren();
    for (const [index, request] of requests.entries()) {
        const row = document.createElement('div');
        row.className = 'request';
        const label = document.createElement('span');
        label.textContent = `#${index + 1} · ${request.categoryId} · ${request.identity} · ${request.status}`;
        row.append(label);
        for (const outcome of ['成功', '失败']) {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = `${outcome} #${index + 1}`;
            button.disabled = request.status !== '等待中';
            button.addEventListener('click', () => {
                request.status = outcome;
                if (outcome === '成功') request.resolve([`${request.categoryId} 的子项（${request.identity}）`]);
                else request.reject(new Error(`${request.categoryId} 的模拟错误`));
                renderRequests();
            });
            row.append(button);
        }
        byId('requests').append(row);
    }
}

const loadItems = createSharedLoader((categoryId, identity) => new Promise((resolve, reject) => {
    requests.push({ categoryId, identity, resolve, reject, status: '等待中' });
    renderRequests();
}));

const view = createView(loadItems, (state) => renderState('safe', state));

function loadUnsafe(categoryId, identity) {
    unsafe = { status: 'loading', items: [], error: '' };
    renderState('unsafe', unsafe);
    loadItems(categoryId, identity).then(
        (items) => { unsafe = { status: 'ready', items, error: '' }; renderState('unsafe', unsafe); },
        (error) => { unsafe = { status: 'error', items: [], error: error.message }; renderState('unsafe', unsafe); }
    );
}

function select(categoryId) {
    const identity = byId('identity').value;
    if (selected === categoryId && view.snapshot().identity === identity) return;
    selected = categoryId;
    byId('current').textContent = `当前选择：${categoryId} / ${identity}`;
    view.select(categoryId, identity);
    loadUnsafe(categoryId, identity);
}

byId('choose-a').addEventListener('click', () => select('A'));
byId('choose-b').addEventListener('click', () => select('B'));
byId('identity').addEventListener('change', () => { if (selected) select(selected); });
byId('retry').addEventListener('click', () => {
    if (!selected) return;
    view.retry();
    loadUnsafe(selected, byId('identity').value);
});
byId('reset').addEventListener('click', () => location.reload());
window.addEventListener('pagehide', () => view.dispose(), { once: true });

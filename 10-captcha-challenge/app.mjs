import { createChallengeFlow } from './core.mjs';

const element = (id) => document.getElementById(id);
const lines = [];
const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
function log(message) {
    lines.unshift(message);
    element('log').textContent = lines.slice(0, 14).join('\n');
}
const flow = createChallengeFlow({
    phone: '13800000000',
    api: {
        async loadImage(id) {
            log(`图片开始 ${id}`);
            await delay(Number(id.split('-').at(-1)) % 2 ? 1400 : 250);
            return new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="220" height="70"><rect width="220" height="70" fill="#e9f1ff"/><text x="35" y="48" font-size="42" fill="#1265df">A123</text></svg>'], { type: 'image/svg+xml' });
        },
        async loadProof(id) { log(`参数开始 ${id}`); await delay(200); return `opaque-${id}`; },
        async sendSms(payload) {
            const result = element('result').value;
            log(`短信开始 ${payload.challengeId} / ${result}`);
            await delay(1000);
            if (result === 'unknown') throw new Error('模拟连接断开');
            if (result === 'failure' || payload.answer !== 'A123') return { accepted: false, message: '假服务拒绝：挑战不正确或发送受限' };
            return { accepted: true, retryAfterSeconds: 60 };
        },
    },
});
let shownUrl = '';
function render() {
    const state = flow.snapshot();
    const nextUrl = state.challenge?.imageUrl ?? '';
    if (shownUrl !== nextUrl) {
        shownUrl = nextUrl;
        element('captcha').hidden = !nextUrl;
        if (nextUrl) element('captcha').src = nextUrl;
        else element('captcha').removeAttribute('src');
    }
    element('refresh').disabled = state.disposed || state.sending;
    element('send').disabled = state.disposed || state.sending || state.remaining > 0 || state.captchaStatus !== 'ready';
    element('send').textContent = state.remaining ? `${state.remaining}s 后可重试` : '发送假短信';
    element('answer').disabled = state.disposed || state.sending;
    element('result').disabled = state.disposed || state.sending;
    element('status').textContent = state.captchaError || state.smsError || `挑战：${state.captchaStatus} / 短信：${state.smsStatus}`;
    element('snapshot').textContent = JSON.stringify(state, null, 2);
}
async function run(label, operation) {
    const task = operation();
    render();
    const result = await task;
    log(`${label}结束：${result.kind}`);
    render();
}
element('refresh').onclick = () => {
    element('answer').value = '';
    void run('刷新', flow.refresh);
};
element('send').onclick = () => void run('短信', () => flow.send(element('answer').value));
function cleanup() {
    element('captcha').removeAttribute('src');
    flow.dispose();
    clearInterval(timer);
    render();
}
element('dispose').onclick = cleanup;
window.addEventListener('pagehide', cleanup, { once: true });
const timer = setInterval(render, 250);
void run('首次加载', flow.refresh);

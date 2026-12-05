// shortcut: 一个实例固定手机号与用途；需要切换输入或跨标签恢复时重新设计任务作用域。
export function createChallengeFlow({ api, phone, mode = 'login', now = Date.now, urls = URL }) {
    if (!/^1\d{10}$/.test(phone) || !['login', 'register', 'reset'].includes(mode)) {
        throw new TypeError('教学模型需要有效手机号格式与明确模式');
    }
    let disposed = false;
    let revision = 0;
    let challenge = null;
    let captchaStatus = 'idle';
    let captchaError = '';
    let smsStatus = 'idle';
    let smsError = '';
    let sending = false;
    let cooldownUntil = 0;

    function releaseImage() {
        if (challenge) urls.revokeObjectURL(challenge.imageUrl);
        challenge = null;
    }

    function snapshot() {
        return Object.freeze({
            revision, disposed, phone, mode, captchaStatus, captchaError,
            challenge, sending, smsStatus, smsError,
            remaining: Math.max(0, Math.ceil((cooldownUntil - now()) / 1000)),
        });
    }

    async function refresh() {
        if (disposed || sending) return { kind: 'blocked' };
        const ticket = ++revision;
        releaseImage();
        captchaStatus = 'loading';
        captchaError = '';
        // shortcut: 仅教学序号；真实接入必须改用服务端签发、验证和绑定的挑战。
        const id = `demo-${mode}-${ticket}`;
        try {
            const image = await api.loadImage(id);
            if (disposed || ticket !== revision) return { kind: 'stale' };
            if (!(image instanceof Blob)) throw new TypeError('图片协议错误');
            const proof = await api.loadProof(id);
            if (disposed || ticket !== revision) return { kind: 'stale' };
            if (typeof proof !== 'string' || !proof.trim()) throw new TypeError('挑战参数缺失');
            const imageUrl = urls.createObjectURL(image);
            challenge = Object.freeze({ id, proof, imageUrl });
            captchaStatus = 'ready';
            return { kind: 'ready' };
        } catch (error) {
            if (disposed || ticket !== revision) return { kind: 'stale' };
            captchaStatus = 'error';
            captchaError = error instanceof Error ? error.message : '图片加载失败';
            return { kind: 'failed' };
        }
    }

    async function send(answer) {
        if (disposed || sending || now() < cooldownUntil) return { kind: 'blocked' };
        if (captchaStatus !== 'ready' || !challenge || !/^[A-Za-z0-9]{4}$/.test(answer)) {
            return { kind: 'invalid' };
        }
        const captured = challenge;
        const ticket = revision;
        sending = true;
        smsStatus = 'sending';
        smsError = '';
        try {
            const response = await api.sendSms(Object.freeze({
                phone, mode, answer, challengeId: captured.id, proof: captured.proof,
            }));
            if (disposed || ticket !== revision) return { kind: 'stale' };
            if (response?.accepted === false) {
                smsStatus = 'failed';
                smsError = typeof response.message === 'string' ? response.message : '业务拒绝';
                return { kind: 'failed' };
            }
            if (response?.accepted !== true || !Number.isFinite(response.retryAfterSeconds)
                || response.retryAfterSeconds <= 0) {
                throw new TypeError('未收到明确发送确认');
            }
            cooldownUntil = now() + response.retryAfterSeconds * 1000;
            smsStatus = 'sent';
            return { kind: 'sent' };
        } catch {
            if (disposed || ticket !== revision) return { kind: 'stale' };
            smsStatus = 'unknown';
            smsError = '发送结果未知；不要自动重发，请按服务端规则稍后确认';
            return { kind: 'unknown' };
        } finally {
            if (!disposed && ticket === revision) sending = false;
        }
    }

    function dispose() {
        if (disposed) return;
        disposed = true;
        revision += 1;
        releaseImage();
        captchaStatus = 'disposed';
        sending = false;
    }

    return Object.freeze({ snapshot, refresh, send, dispose });
}

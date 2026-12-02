export function isLoggedIn(session) {
    return session?.kind === 'user';
}

export function entryHint(session, permission) {
    if (!isLoggedIn(session)) return 'login-required';
    if (permission === 'allowed') return 'show-entry';
    return permission === 'denied' ? 'forbidden' : 'permission-unknown';
}

function sessionFrom(value) {
    if (value === null) return null;
    if (!value || !['visitor', 'user'].includes(value.kind) ||
        typeof value.subject !== 'string' || !value.subject.trim() ||
        typeof value.token !== 'string' || !value.token.trim()) {
        throw new Error('INVALID_SESSION');
    }
    return Object.freeze({ kind: value.kind, subject: value.subject, token: value.token });
}

export function createIdentityView() {
    let session = null;
    let major = null;
    let epoch = 0;
    let sequence = 0;
    let view = emptyView();

    function emptyView() {
        return Object.freeze({ status: 'idle', items: Object.freeze([]), error: null });
    }

    function clearView() {
        sequence++;
        view = emptyView();
    }

    function read() {
        return Object.freeze({ session, major, epoch, view });
    }

    function replaceSession(value) {
        const next = sessionFrom(value);
        epoch++;
        session = next;
        clearView();
    }

    function selectMajor(value) {
        if (value !== null && (typeof value !== 'string' || !value.trim())) {
            throw new Error('INVALID_MAJOR');
        }
        if (major === value) return;
        major = value;
        clearView();
    }

    function renew(expected, value) {
        if (!session || session !== expected) return false;
        const next = sessionFrom(value);
        if (!next || next.kind !== session.kind || next.subject !== session.subject) {
            throw new Error('IDENTITY_CHANGED');
        }
        session = next;
        return true;
    }

    async function loadMine(fetchMine) {
        if (!isLoggedIn(session)) throw new Error('LOGIN_REQUIRED');
        if (!major) throw new Error('MAJOR_REQUIRED');
        if (typeof fetchMine !== 'function') throw new Error('INVALID_FETCHER');
        const startedEpoch = epoch;
        const startedMajor = major;
        const requestId = ++sequence;
        const startedSession = session;
        const isCurrent = () => epoch === startedEpoch && major === startedMajor && sequence === requestId;
        view = Object.freeze({ status: 'loading', items: Object.freeze([]), error: null });
        try {
            const items = await fetchMine({ session: startedSession, major: startedMajor });
            if (!isCurrent()) return 'stale';
            if (!Array.isArray(items) || !items.every((item) => typeof item === 'string')) {
                throw new Error('INVALID_ITEMS');
            }
            view = Object.freeze({ status: 'ready', items: Object.freeze([...items]), error: null });
            return 'ready';
        } catch (error) {
            if (!isCurrent()) return 'stale';
            view = Object.freeze({ status: 'error', items: Object.freeze([]), error: '读取失败，请重试' });
            return 'error';
        }
    }

    return { read, replaceSession, selectMajor, renew, loadMine };
}

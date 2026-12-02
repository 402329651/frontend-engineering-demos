export function failure(code, message) {
    return Object.assign(new Error(message), { code });
}

function checkedSession(value) {
    if (!value || !['subject', 'credential'].every((key) => typeof value[key] === 'string' && value[key].trim())) {
        throw failure('INVALID_SESSION', '恢复接口没有返回有效的教学会话');
    }
    return Object.freeze({ subject: value.subject, credential: value.credential });
}

export function createSessionClient({ initialSession, send, renew }) {
    let session = checkedSession(initialSession);
    let epoch = 0;
    const pending = new Map();

    function assertCurrent(startEpoch) {
        if (epoch !== startEpoch || !session) throw failure('IDENTITY_CHANGED', '身份已变化，旧任务结束');
    }

    async function recover(expired, startEpoch) {
        assertCurrent(startEpoch);
        if (session.credential !== expired.credential) return session;
        const key = JSON.stringify([startEpoch, expired.credential]);
        if (!pending.has(key)) {
            const task = Promise.resolve().then(async () => {
                assertCurrent(startEpoch);
                const restored = checkedSession(await renew(expired));
                assertCurrent(startEpoch);
                if (restored.subject !== expired.subject || restored.credential === expired.credential) {
                    throw failure('INVALID_RENEWAL', '续期不得换人，也不能返回原失效凭证');
                }
                session = restored;
                return restored;
            }).finally(() => pending.delete(key));
            pending.set(key, task);
        }
        return pending.get(key);
    }

    async function request(operation) {
        if (!operation || !['safe-read', 'write'].includes(operation.kind) ||
            typeof operation.resource !== 'string' || !operation.resource.trim()) {
            throw failure('INVALID_OPERATION', '必须声明资源和业务语义');
        }
        const command = Object.freeze({ kind: operation.kind, resource: operation.resource });
        const startEpoch = epoch;
        assertCurrent(startEpoch);
        const startedWith = session;
        let result;
        try {
            result = await send({ ...command, session: startedWith, attempt: 0 });
        } catch (error) {
            assertCurrent(startEpoch);
            if (command.kind !== 'safe-read' || error?.code !== 'SESSION_EXPIRED') throw error;
            await recover(startedWith, startEpoch);
            assertCurrent(startEpoch);
            try {
                result = await send({ ...command, session, attempt: 1 });
            } catch (replayError) {
                assertCurrent(startEpoch);
                throw replayError;
            }
        }
        assertCurrent(startEpoch);
        return result;
    }

    return {
        request,
        readSession: () => session,
        replaceSession(value) {
            const next = value === null ? null : checkedSession(value);
            epoch += 1;
            session = next;
        },
    };
}

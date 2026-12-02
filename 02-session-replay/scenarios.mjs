import { createSessionClient, failure } from './core.mjs';

export const scenarios = {
    read: '安全读取：恢复后重放一次',
    parallel: '三个读取：只恢复一次',
    exhausted: '再次过期：停止重放',
    unknown: '写入结果未知：不自动再写',
    switched: '恢复期间换账号：旧任务结束',
    failed: '恢复失败：所有等待者结束',
};

export async function runScenario(name, onEvent = () => {}) {
    if (!Object.hasOwn(scenarios, name)) throw new Error('Unknown scenario');
    const counts = { sends: 0, renewals: 0, reads: 0, writes: 0, naiveWrites: 0 };
    const events = [];
    const log = (message) => { events.push(message); onEvent(message); };
    let client;
    client = createSessionClient({
        initialSession: { subject: '演示用户A', credential: 'demo-old' },
        async send({ kind, session, attempt }) {
            counts.sends += 1;
            log(`${kind === 'write' ? '写入' : '读取'}发送 #${counts.sends}，身份=${session.subject}，重放=${attempt}`);
            if (kind === 'write') {
                counts.writes += 1;
                log('假服务：已创建一条记录，但响应丢失');
                throw failure('RESULT_UNKNOWN', '结果未知，请查询记录，不要盲目再次提交');
            }
            if (attempt === 0 || name === 'exhausted') {
                throw failure('SESSION_EXPIRED', '假服务按约定拒绝过期凭证，未执行读取');
            }
            counts.reads += 1;
            log(`假服务：已执行读取，结果属于${session.subject}`);
            return { subject: session.subject, text: '教学列表' };
        },
        async renew(previous) {
            counts.renewals += 1;
            log(`开始会话恢复 #${counts.renewals}`);
            if (name === 'switched') {
                client.replaceSession({ subject: '演示用户B', credential: 'demo-b' });
                log('用户显式切换为B，旧身份代次失效');
            }
            if (name === 'failed') throw failure('RENEWAL_FAILED', '会话恢复失败，请重新登录或稍后重试');
            return { subject: previous.subject, credential: 'demo-new' };
        },
    });
    const total = ['parallel', 'failed'].includes(name) ? 3 : 1;
    const results = await Promise.allSettled(Array.from({ length: total }, () => client.request({
        kind: name === 'unknown' ? 'write' : 'safe-read', resource: 'demo-records',
    })));
    for (const result of results) {
        log(result.status === 'fulfilled' ? `完成：${result.value.subject}的读取成功` : `结束：${result.reason.code} / ${result.reason.message}`);
    }
    if (name === 'unknown') {
        const naiveService = () => {
            counts.naiveWrites += 1;
            if (counts.naiveWrites === 1) throw failure('RESULT_UNKNOWN', '首次写入的响应丢失');
            return { saved: true };
        };
        try {
            naiveService();
        } catch (error) {
            if (error.code !== 'RESULT_UNKNOWN') throw error;
            naiveService();
        }
        log('反例（独立假服务）：首次写入后丢响应，盲目再发又创建一条，共2条');
    }
    return { counts, events, results, subject: client.readSession()?.subject };
}

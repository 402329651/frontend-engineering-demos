import { scenarios, runScenario } from './scenarios.mjs';

const navigation = document.querySelector('#scenarios');
const events = document.querySelector('#events');
const summary = document.querySelector('#summary');

for (const [name, title] of Object.entries(scenarios)) {
    const button = document.createElement('button');
    button.textContent = title;
    button.dataset.scenario = name;
    button.setAttribute('aria-pressed', 'false');
    button.addEventListener('click', async () => {
        const buttons = [...navigation.querySelectorAll('button')];
        buttons.forEach((item) => { item.disabled = true; item.setAttribute('aria-pressed', String(item === button)); });
        events.replaceChildren();
        summary.textContent = '教学场景运行中…';
        try {
            const result = await runScenario(name, (message) => {
                const item = document.createElement('li');
                item.textContent = message;
                events.append(item);
            });
            for (const key of ['sends', 'renewals', 'reads', 'writes']) {
                document.getElementById(key).textContent = result.counts[key];
            }
            summary.textContent = name === 'unknown'
                ? `安全策略：实际写入${result.counts.writes}次，结果未知；盲目重试反例：独立假服务创建${result.counts.naiveWrites}条记录。`
                : `${title}：${result.results.filter((item) => item.status === 'fulfilled').length}个成功，${result.results.filter((item) => item.status === 'rejected').length}个明确结束。当前身份：${result.subject}。`;
            document.body.dataset.completed = name;
        } catch (error) {
            summary.textContent = `演示异常：${error.message}`;
        } finally {
            buttons.forEach((item) => { item.disabled = false; });
        }
    });
    navigation.append(button);
}

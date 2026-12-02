export function createSharedLoader(load) {
    const pending = new Map();
    return function loadItems(categoryId, identity) {
        const key = JSON.stringify([categoryId, identity]);
        if (pending.has(key)) return pending.get(key);
        const task = Promise.resolve()
            .then(() => load(categoryId, identity))
            .finally(() => {
                if (pending.get(key) === task) pending.delete(key);
            });
        pending.set(key, task);
        return task;
    };
}

export function createView(loadItems, onChange) {
    let current = null;
    let result = null;
    let deactivate = () => {};
    let disposed = false;

    function snapshot() {
        if (!current) return { status: 'idle', items: [], error: '' };
        const key = JSON.stringify([current.categoryId, current.identity, current.attempt]);
        const visible = result?.key === key ? result : null;
        return {
            ...current,
            status: visible?.status ?? 'loading',
            items: visible?.items ?? [],
            error: visible?.error ?? '',
        };
    }

    function start() {
        deactivate();
        let active = true;
        deactivate = () => { active = false; };
        const { categoryId, identity, attempt } = current;
        const key = JSON.stringify([categoryId, identity, attempt]);
        onChange(snapshot());
        loadItems(categoryId, identity).then(
            (items) => {
                if (!active || disposed) return;
                result = { key, status: 'ready', items, error: '' };
                onChange(snapshot());
            },
            (error) => {
                if (!active || disposed) return;
                result = { key, status: 'error', items: [], error: error instanceof Error ? error.message : String(error) };
                onChange(snapshot());
            }
        );
    }

    return {
        select(categoryId, identity) {
            if (disposed) throw new Error('消费者已卸载');
            if (current?.categoryId === categoryId && current?.identity === identity) return;
            current = { categoryId, identity, attempt: 0 };
            start();
        },
        retry() {
            if (disposed || !current) return;
            current = { ...current, attempt: current.attempt + 1 };
            start();
        },
        snapshot,
        dispose() {
            disposed = true;
            deactivate();
        },
    };
}

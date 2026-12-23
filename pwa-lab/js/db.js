// Loaded by the page and, through importScripts, by the service worker: no window, no document.
const LabDB = (() => {
    const NAME = 'pwa-lab';
    // The worker takes the version it finds: the page updates at once, the worker only when the user agrees.
    const VERSION = typeof window === 'undefined' ? undefined : 1;
    const auto = { keyPath: 'n', autoIncrement: true };
    const STORES = {
        kv: undefined,              // settings, keys passed separately
        proofs: { keyPath: 'id' },  // one per feature: { id, t, evidence, via, mode, count }
        events: auto,               // what the worker saw, also while no page was open: { t, kind, text, feature }
        inbox: auto,                // what the OS delivered: { t, via, title, text, url, files: [File] }
        outbox: auto                // queued for Background Sync: { t, text }
    };
    let opening = null;

    function open() {
        return opening ??= new Promise((resolve, reject) => {
            const req = indexedDB.open(NAME, VERSION);
            req.onupgradeneeded = () => {
                for (const [name, opts] of Object.entries(STORES)) {
                    if (!req.result.objectStoreNames.contains(name)) req.result.createObjectStore(name, opts);
                }
            };
            req.onsuccess = () => {
                // Without this an open tab blocks reset() and every future schema upgrade.
                req.result.onversionchange = () => { req.result.close(); opening = null; };
                req.result.onclose = () => { opening = null; };
                resolve(req.result);
            };
            req.onerror = () => { opening = null; reject(req.error); };
        });
    }

    async function run(store, mode, fn) {
        const tx = (await open()).transaction(store, mode);
        const req = fn(tx.objectStore(store));
        return new Promise((resolve, reject) => {
            tx.oncomplete = () => resolve(req?.result);
            tx.onabort = tx.onerror = () => reject(tx.error ?? req?.error);
        });
    }

    return {
        NAME,
        open,
        get: (store, key) => run(store, 'readonly', s => s.get(key)),
        all: store => run(store, 'readonly', s => s.getAll()),
        put: (store, value, key) => run(store, 'readwrite', s => key === undefined ? s.put(value) : s.put(value, key)),
        delete: (store, key) => run(store, 'readwrite', s => s.delete(key)),
        clear: store => run(store, 'readwrite', s => s.clear()),
        async prove(id, evidence, via, mode = '') {
            const old = await this.get('proofs', id);
            const proof = { id, t: Date.now(), evidence, via, mode, count: (old?.count ?? 0) + 1 };
            await this.put('proofs', proof);
            return proof;
        },
        async drop() {
            if (opening) (await opening).close();
            opening = null;
            await new Promise((resolve, reject) => {
                const req = indexedDB.deleteDatabase(NAME);
                req.onsuccess = resolve;
                req.onerror = () => reject(req.error);
            });
        }
    };
})();

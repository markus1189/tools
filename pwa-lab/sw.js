// Scope is this directory only. Cache Storage, IndexedDB and permissions are shared with every other
// tool on the origin, so everything created here carries the prefix below.
const LabSW = {
    PREFIX: 'pwa-lab-',
    VERSION: 'v1',
    channel: new BroadcastChannel('pwa-lab'),
    handlers: {},

    // Answers Lab.sw(type, data) from the page; the return value is the reply.
    on(type, fn) { this.handlers[type] = fn; },

    // Persist first, then broadcast: the event may have woken the worker with no page open.
    async event(kind, text, feature) {
        const entry = { t: Date.now(), kind, text, feature };
        const n = await LabDB.put('events', entry);
        if (n > 500) await LabDB.delete('events', n - 500);
        this.channel.postMessage({ type: 'event', entry });
    },

    async prove(feature, evidence) {
        const proof = await LabDB.prove(feature, evidence, 'service worker');
        this.channel.postMessage({ type: 'proof', proof });
    }
};

self.addEventListener('message', event => {
    const { type, data } = event.data ?? {};
    const port = event.ports[0];
    const fn = LabSW.handlers[type];
    if (!fn) return port?.postMessage({ error: `The worker has no handler for "${type}"` });
    event.waitUntil((async () => {
        try {
            const result = await fn(data, event);
            port?.postMessage({ result });
        } catch (err) {
            port?.postMessage({ error: `${err.name}: ${err.message}` });
        }
    })());
});

// sw-offline.js holds the catch-all fetch handler, so it comes last. Any other fetch listener that
// answers a request must also call event.stopImmediatePropagation().
importScripts('js/db.js', 'sw-launch.js', 'sw-background.js', 'sw-offline.js');

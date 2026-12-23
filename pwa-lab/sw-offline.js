// Installation, the app shell, and the answers behind the demos in js/offline.js and js/storage.js.
(() => {
    const SCOPE = self.registration.scope;
    const SHELL_PREFIX = `${LabSW.PREFIX}shell-`;
    const SHELL_CACHE = SHELL_PREFIX + LabSW.VERSION;
    const PATIENCE = 3000;
    const SAME_PAGE_PATIENCE = 8000;   // see networkFirst()
    const started = Date.now();
    const absolute = path => new URL(path, SCOPE).href;

    // Without one of these the app cannot start, so the installation has to fail.
    const ESSENTIAL = ['./', 'index.html', 'offline.html', 'js/db.js', 'js/lab.js'];
    const OPTIONAL = [
        'manifest.webmanifest', 'tab.html', 'transition.html',
        'js/install.js', 'js/launch.js', 'js/window.js', 'js/offline.js', 'js/webpush.js', 'js/background.js',
        'js/storage.js', 'js/opfs-worker.js', 'js/device.js', 'js/hardware.js', 'js/media.js',
        'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
        'icons/maskable-192.png', 'icons/maskable-512.png', 'icons/monochrome-512.png',
        'demo/stream-part.txt', 'demo/prerender.html'
    ];
    const SHELL = new Set([...ESSENTIAL, ...OPTIONAL].map(absolute));

    // ---- install and activate
    async function store(cache, url, signal) {
        // GitHub Pages sends max-age=600; without 'reload' the new cache could start with old files.
        const response = await fetch(new Request(url, { cache: 'reload' }), { signal });
        if (!response.ok || response.redirected) throw new Error(`${url} answered ${response.status}`);
        await cache.put(url, response);
    }

    async function precache() {
        const cache = await caches.open(SHELL_CACHE);
        // A single hanging picture must not keep the worker from ever becoming active.
        const optional = Promise.allSettled(OPTIONAL.map(path => store(cache, absolute(path), AbortSignal.timeout(15000))));
        await Promise.all(ESSENTIAL.map(path => store(cache, absolute(path))));
        await optional;
    }

    // Any page on this origin can delete the cache while the worker lives on.
    async function refill() {
        const cache = await caches.open(SHELL_CACHE);
        const have = new Set((await cache.keys()).map(request => request.url));
        await Promise.allSettled([...SHELL].filter(url => !have.has(url)).map(url => store(cache, url)));
    }

    // String patterns resolve against the script URL, so these stay inside demo/. One call per rule:
    // an invalid rule rejects its whole call.
    const ROUTES = [
        { condition: { urlPattern: 'demo/route-network.txt' }, source: 'network' },
        { condition: { urlPattern: 'demo/route-cache.txt' }, source: { cacheName: `${LabSW.PREFIX}routes` } },
        { condition: { urlPattern: 'demo/route-race.txt' }, source: 'race-network-and-fetch-handler' }
    ];

    // No skipWaiting() here: the update banner needs a worker that waits.
    self.addEventListener('install', event => {
        event.waitUntil(precache());
        for (const rule of event.addRoutes ? ROUTES : []) {
            event.addRoutes(rule).catch(err => console.warn(`Static route ${rule.condition.urlPattern}:`, err));
        }
    });

    self.addEventListener('activate', event => event.waitUntil((async () => {
        for (const name of await caches.keys()) {
            if (name.startsWith(SHELL_PREFIX) && name !== SHELL_CACHE) await caches.delete(name);
        }
        try {
            await self.registration.navigationPreload?.enable();
        } catch (err) { console.warn('Navigation preload:', err); }
        await self.clients.claim();
    })()));

    // ---- app shell
    // How recent page loads were answered. Lost when the worker stops, which is fine: a page asks at startup.
    const loads = [];
    const loadOf = client => client && loads.findLast(load => load.client === client);

    function begin(event) {
        const load = {
            url: event.request.url, client: event.resultingClientId, source: 'network', preload: false, files: 0
        };
        loads.push(load);
        if (loads.length > 30) loads.shift();
        return load;
    }

    async function timed(load, answer) {
        const t0 = performance.now();
        const response = await answer;
        load.waited = Math.round((performance.now() - t0) * 10) / 10;
        return response;
    }

    async function preloaded(event, load) {
        const response = await event.preloadResponse;
        // Without a network Chrome rejects, Firefox resolves with an error response.
        if (response?.type === 'error') throw new TypeError('The preload request failed');
        load.preload = !!response;
        return response;
    }

    // The browser's HTTP cache may answer a preload, even offline, with a copy up to 10 minutes old.
    // A device clock that is off only costs a second request.
    const isNew = response => Math.abs(Date.now() - Date.parse(response.headers.get('Date'))) < 5000;

    // caches.match() would search the caches of every tool on this origin.
    const cached = async (name, url) => (await caches.open(name)).match(url);

    // With the max-age=600 of GitHub Pages, Chrome's memory cache would reuse a script on the next page load
    // without asking this worker at all.
    const shellResponse = response => marked(response, { 'Cache-Control': 'no-cache' });
    const stored = async key => {
        const copy = await cached(SHELL_CACHE, key);
        return copy && shellResponse(copy);
    };

    // Network first, because nothing here is built or stamped: a deploy that only changes page scripts leaves
    // sw.js as it was, and a cache-first shell would then never show it. The price is one revalidation per file.
    // Scripts of a page that came from the network wait longer: after a deploy the stored copy may not fit that page.
    async function networkFirst(event, key, get, load, patience = PATIENCE) {
        const network = (async () => {
            const response = await get();
            if (!response.ok || response.redirected) {
                throw Object.assign(new Error(`HTTP ${response.status}`), { response });
            }
            // The body too, not only the headers: an answer that stalls halfway has to lose against the stored copy.
            const whole = new Response(await response.blob(), { status: response.status, headers: response.headers });
            const copy = whole.clone();
            event.waitUntil(caches.open(SHELL_CACHE).then(cache => cache.put(key, copy)).catch(() => {}));
            return shellResponse(whole);
        })();
        event.waitUntil(network.catch(() => {}));

        let failure = null;
        const winner = await Promise.race([
            network.catch(err => { failure = err; }),
            new Promise(resolve => setTimeout(resolve, patience))
        ]);
        if (winner) return winner;
        const copy = await stored(key);
        if (!copy) return network.catch(err => err.response ?? Response.error());
        if (load) {
            load.source = 'cache';
            load.offline = !!failure && !failure.response;
            load.reason = failure?.message ?? `no answer within ${patience} ms`;
        }
        return copy;
    }

    async function otherPage(event, url, load) {
        try {
            const response = await preloaded(event, load);
            if (pretendsOffline(url)) throw new TypeError('offline, simulated');
            return response ?? await fetch(event.request);
        } catch (err) { return fallback(load, err.message); }
    }

    async function fallback(load, reason) {
        Object.assign(load, { source: 'fallback', reason });
        return await stored(absolute('offline.html'))
            ?? new Response('You are offline, and the stored copy of this app was deleted.', { status: 503 });
    }

    self.addEventListener('fetch', event => {
        const { request } = event;
        const url = new URL(request.url);
        if (request.method !== 'GET' || !url.href.startsWith(SCOPE)) return;
        const key = url.origin + url.pathname;

        if (request.mode === 'navigate') {
            const load = begin(event);
            if (!SHELL.has(key)) return event.respondWith(timed(load, otherPage(event, url, load)));
            event.waitUntil(refill());
            const get = async () => {
                const early = await preloaded(event, load);
                if (early && isNew(early)) return early;
                load.preload = false;
                return fetch(key, { cache: 'no-cache' });
            };
            return event.respondWith(timed(load, networkFirst(event, key, get, load).then(response =>
                response.type === 'error' ? fallback(load, 'no network and no stored copy') : response)));
        }

        const demo = DEMOS.get(key.slice(SCOPE.length));
        if (demo) return event.respondWith(demo(event, url));
        // no-store is how a page asks whether the server can be reached.
        if (!SHELL.has(key) || request.cache === 'no-store') return;

        const load = loadOf(event.clientId);
        event.respondWith((async () => {
            // One source per page load: a page from the cache gets its scripts from there too, without waiting again.
            if (load?.source === 'cache') {
                const copy = await stored(key);
                if (copy) {
                    load.files++;
                    return copy;
                }
            }
            return networkFirst(event, key, () => fetch(request, { cache: 'no-cache' }), null,
                load?.source === 'network' ? SAME_PAGE_PATIENCE : PATIENCE);
        })());
    });

    // ---- demo answers
    const pretendsOffline = url => url.searchParams.has('offline') && url.href.startsWith(absolute('demo/'));

    function marked(response, headers) {
        const all = new Headers(response.headers);
        for (const [name, value] of Object.entries(headers)) all.set(name, value);
        return new Response(response.body, { status: response.status, headers: all });
    }

    async function strategy(event, url) {
        const key = url.origin + url.pathname;
        const cache = await caches.open(`${LabSW.PREFIX}strategies`);
        const fromCache = async () => {
            const copy = await cache.match(key);
            return copy && marked(copy, { 'x-lab-source': 'cache' });
        };
        const fromNetwork = async () => {
            if (pretendsOffline(url)) throw new TypeError('offline, simulated');
            const response = marked(await fetch(key, { cache: 'no-store' }), { 'x-lab-source': 'network', 'x-lab-fetched': Date.now() });
            if (response.ok) await cache.put(key, response.clone());
            return response;
        };
        const none = reason => new Response(reason, { status: 504, headers: { 'x-lab-source': 'none' } });
        const plans = {
            'cache-only': async () => await fromCache() ?? none('nothing stored'),
            'cache-first': async () => await fromCache() ?? await fromNetwork(),
            'network-first': () => fromNetwork().catch(async err => await fromCache() ?? Promise.reject(err)),
            'stale-while-revalidate': async () => {
                const copy = await fromCache();
                const update = fromNetwork();
                event.waitUntil(update.catch(() => {}));
                return copy ?? update;
            },
            'network-only': fromNetwork
        };
        try {
            return await plans[url.searchParams.get('strategy')]();
        } catch (err) { return none(err.message); }
    }

    function streamed(event) {
        const { readable, writable } = new TransformStream();
        const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
        const say = async text => {
            const writer = writable.getWriter();
            await writer.write(new TextEncoder().encode(text));
            writer.releaseLock();
        };
        event.waitUntil((async () => {
            await say('1 Sent at once by the worker\n');
            const part = await cached(SHELL_CACHE, absolute('demo/stream-part.txt')) ?? await fetch(absolute('demo/stream-part.txt'));
            await part.body.pipeTo(writable, { preventClose: true });
            for (const n of [3, 4, 5]) {
                await pause(250);
                await say(`${n} Written 250 ms later\n`);
            }
            await writable.close();
        })().catch(() => {}));   // the reader may go away halfway
        return new Response(readable, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }

    function synthetic() {
        const time = new Date().toLocaleTimeString('en-GB');
        return new Response(`<svg xmlns="http://www.w3.org/2000/svg" width="320" height="90" viewBox="0 0 320 90" font-family="monospace">
<rect width="320" height="90" rx="10" fill="#1e1e1e"/><circle cx="42" cy="45" r="18" fill="#f97316"/>
<text x="76" y="41" fill="#e5e5e5" font-size="15">Drawn by the worker</text>
<text x="76" y="63" fill="#9a9a9a" font-size="13">${time}, worker ${LabSW.VERSION}</text></svg>`,
        { headers: { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' } });
    }

    // 20 s of 8-bit mono at 8 kHz, one note per second, so a jump can be heard.
    function tone() {
        const rate = 8000, seconds = 20, size = rate * seconds;
        const view = new DataView(new ArrayBuffer(44 + size));
        const text = (at, s) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
        text(0, 'RIFF'); view.setUint32(4, 36 + size, true); text(8, 'WAVEfmt ');
        view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
        view.setUint32(24, rate, true); view.setUint32(28, rate, true);
        view.setUint16(32, 1, true); view.setUint16(34, 8, true);
        text(36, 'data'); view.setUint32(40, size, true);
        const scale = [0, 2, 4, 5, 7, 9, 11];
        for (let i = 0; i < size; i++) {
            const second = Math.floor(i / rate), at = i % rate / rate;
            const hz = 220 * 2 ** ((scale[second % 7] + 12 * Math.floor(second / 7)) / 12);
            view.setUint8(44 + i, 128 + 45 * Math.sin(2 * Math.PI * hz * at) * Math.min(1, at * 40) * (1 - at));
        }
        return new Response(view.buffer, { headers: { 'Content-Type': 'audio/wav' } });
    }

    const ranges = [];

    // Chrome cannot seek in media that a worker answers with a plain 200, although it plays.
    async function media(event, url) {
        const key = url.origin + url.pathname;
        const cache = await caches.open(`${LabSW.PREFIX}media`);
        if (!await cache.match(key)) await cache.put(key, tone());
        const response = await cache.match(key);
        const range = event.request.headers.get('Range');
        const wanted = url.searchParams.has('range') && /^bytes=(\d*)-(\d*)$/.exec(range ?? '');
        if (!wanted) {
            ranges.push({ range, status: 200 });
            return response;
        }
        const blob = await response.blob();
        const start = wanted[1] ? Number(wanted[1]) : Math.max(0, blob.size - Number(wanted[2]));
        const end = wanted[1] && wanted[2] ? Math.min(Number(wanted[2]), blob.size - 1) : blob.size - 1;
        const valid = start <= end && (wanted[1] || wanted[2]);
        ranges.push({ range, status: valid ? 206 : 416 });
        if (!valid) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${blob.size}` } });
        return new Response(blob.slice(start, end + 1), {
            status: 206,
            headers: {
                'Content-Type': 'audio/wav', 'Accept-Ranges': 'bytes',
                'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${blob.size}`
            }
        });
    }

    // Where the browser supports static routes, the first two never arrive here.
    const routed = async event => marked(await fetch(event.request), { 'x-lab-source': 'fetch handler' });

    const DEMOS = new Map([
        ['demo/strategy.txt', strategy],
        ['demo/stream.txt', streamed],
        ['demo/worker-only.svg', synthetic],
        ['demo/tone.wav', media],
        ['demo/route-network.txt', routed],
        ['demo/route-cache.txt', routed],
        ['demo/route-race.txt', routed],
        ['demo/route-none.txt', routed]
    ]);

    // ---- messages from js/offline.js
    LabSW.on('offline:skip-waiting', () => self.skipWaiting());

    // Asked by every page at startup, so this also heals a cache that a reset deleted under a worker kept alive by a second tab.
    LabSW.on('offline:info', (_, event) => {
        event.waitUntil(refill());
        return {
            version: LabSW.VERSION, script: self.location.href, started,
            routes: 'addRoutes' in (self.InstallEvent?.prototype ?? {})
        };
    });

    LabSW.on('offline:load', (url, event) => {
        const byUrl = wanted => loads.findLast(load => load.url === wanted);
        return (url ? byUrl(url) : loadOf(event.source.id) ?? byUrl(event.source.url)) ?? null;
    });

    LabSW.on('offline:shell', async () => {
        const cache = await caches.open(SHELL_CACHE);
        const missing = [];
        let bytes = 0;
        for (const url of SHELL) {
            const response = await cache.match(url);
            if (response) bytes += (await response.blob()).size;
            else missing.push(url.slice(SCOPE.length));
        }
        return { name: SHELL_CACHE, total: SHELL.size, missing, bytes };
    });

    // A fetch from inside the worker does not pass its own fetch handler: this is what the server says.
    LabSW.on('offline:server-status', async path => {
        try { return (await fetch(absolute(path), { cache: 'no-store' })).status; } catch { return 0; }
    });

    LabSW.on('offline:ranges', () => ranges.splice(0));

    LabSW.on('offline:clients', async (_, event) => {
        // With includeUncontrolled the list holds the windows of every tool on this origin.
        const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        return all.filter(client => client.url.startsWith(SCOPE) && client.frameType !== 'nested').map(client => ({
            id: client.id, path: `./${client.url.slice(SCOPE.length)}`,
            visibilityState: client.visibilityState, focused: client.focused, me: client.id === event.source.id
        }));
    });

    LabSW.on('offline:focus', async id => (await (await self.clients.get(id)).focus()).focused);

    LabSW.on('offline:tell', async ({ id, text }) => {
        const client = await self.clients.get(id);
        if (!client) throw new Error('That window is gone');
        const { port1, port2 } = new MessageChannel();
        const t0 = performance.now();
        const answer = new Promise((resolve, reject) => {
            port1.onmessage = ({ data }) => resolve({ text: data, ms: performance.now() - t0 });
            setTimeout(() => reject(new Error('That window did not answer within 3 s')), 3000);
        });
        client.postMessage({ type: 'offline:hello', text }, [port2]);
        return answer.finally(() => port1.close());
    });

    LabSW.on('offline:shout', async ({ source, sink }) => {
        await source.pipeThrough(new TransformStream({
            transform: (chunk, controller) => controller.enqueue(chunk.toUpperCase())
        })).pipeTo(sink);
    });

    LabSW.on('offline:lock', ({ name, wait }) =>
        self.navigator.locks.request(name, wait ? {} : { ifAvailable: true }, lock => ({ got: !!lock, t: Date.now() })));

    const chat = new BroadcastChannel(`${LabSW.PREFIX}chat`);
    chat.onmessage = ({ data }) => {
        if (data.type === 'ping') chat.postMessage({ type: 'pong', n: data.n, from: 'the service worker' });
    };

    // ---- for js/storage.js
    LabSW.on('storage:digest', async key => {
        const blob = await LabDB.get('kv', key);
        if (!(blob instanceof Blob)) return null;
        const hash = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
        return { size: blob.size, hash: [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, '0')).join('') };
    });

    self.addEventListener('cookiechange', event => {
        const mine = cookie => cookie.name === 'pwa_lab_demo';
        const set = event.changed.find(mine);
        if (!set && !event.deleted.some(mine)) return;
        const text = set ? `pwa_lab_demo is now "${set.value}"` : 'pwa_lab_demo was deleted';
        event.waitUntil(LabSW.event('cookiechange', text, 'cookie-change')
            .then(() => LabSW.prove('cookie-change', `the worker got a cookiechange event: ${text}`)));
    });
})();

// The worker side of these demos is in sw-offline.js.

// Also used by js/storage.js.
function labTable(head, rows) {
    const { h } = Lab;
    return h('table', { class: 'wide lab-table' },
        h('thead', {}, h('tr', {}, ...head.map(cell => h('th', {}, cell)))),
        h('tbody', {}, ...rows.map(row => h('tr', {}, ...row.map(cell => h('td', {}, cell))))));
}

(() => {
    const { h } = Lab;
    Lab.css(`
        .lab-table { border-collapse: collapse; width: 100%; font-size: .88rem; }
        .lab-table th { color: var(--muted); font-weight: 400; text-align: left; }
        .lab-table th, .lab-table td { padding: 6px 10px 6px 0; border-bottom: 1px solid var(--border); vertical-align: top; }
        .lab-table td { font-variant-numeric: tabular-nums; }
        .lab-table code { font: inherit; overflow-wrap: anywhere; }
        .off-frame { width: 100%; height: 300px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg); }
        .off-hidden { position: absolute; width: 1px; height: 1px; border: 0; opacity: 0; pointer-events: none; }
        .demo a.btn { text-decoration: none; display: inline-flex; align-items: center; }
    `);

    const sleep = time => new Promise(resolve => setTimeout(resolve, time));
    const ms = value => `${value < 10 ? value.toFixed(1) : Math.round(value)}\u00a0ms`;
    const clock = time => new Date(time).toLocaleTimeString('en-GB');
    const kb = bytes => `${Math.round(bytes / 1024)} KB`;
    const scriptName = url => url.slice(Lab.SCOPE.length);
    const url = path => new URL(path, Lab.SCOPE).href;

    const hasWorker = Lab.WEB && 'serviceWorker' in navigator;
    const withWorker = (test = () => true, state = 'ready') => () =>
        !hasWorker ? ['no', 'Needs a service worker, so https:// or localhost'] : test() ? state : 'no';

    // Without the feature a row explains itself; buttons could only fail.
    const register = feature => Lab.register({
        ...feature, render: ctx => [feature.support()].flat()[0] === 'no' ? [] : feature.render(ctx)
    });

    function frame(src, className) {
        const el = h('iframe', { class: className, src, title: 'Demo page' });
        const loaded = new Promise((resolve, reject) => {
            el.addEventListener('load', resolve, { once: true });
            setTimeout(() => reject(new Error('The frame did not load within 10 s')), 10000);
        });
        return { el, loaded };
    }

    // ---- lifecycle and updates
    let repaint = () => {};
    const watched = new WeakSet();
    const UPDATE_KEY = 'offline-update';
    let banner = null;
    let accepted = false;

    function watch(worker, ctx) {
        if (!worker || watched.has(worker)) return;
        watched.add(worker);
        const name = scriptName(worker.scriptURL);
        const steps = [worker.state];
        const t0 = performance.now();
        worker.addEventListener('statechange', async () => {
            steps.push(worker.state);
            repaint();
            const took = ms(performance.now() - t0);
            if (worker.state === 'installed') offerUpdate(await Lab.registration());
            if (worker.state === 'activated') ctx.prove(`${name}: ${steps.join(' → ')} in ${took}`);
            if (worker.state === 'redundant') ctx.line(steps.at(-2) === 'installing' ? `${name} failed to install, the old worker stays` : `${name} was replaced`, 'warn');
        });
    }

    // A first installation also passes through "waiting"; only with an active worker is it an update.
    function offerUpdate(reg) {
        if (!reg?.waiting || !reg.active) return;
        banner?.remove();
        banner = Lab.banner('A new version of PWA Lab is ready.', 'Update now', applyUpdate);
    }

    async function applyUpdate() {
        const reg = await Lab.registration();
        // Looked up now: a later installation may have replaced the worker the banner was made for.
        const next = reg?.waiting;
        if (!next) return Lab.banner('That version is already active.');
        const from = scriptName(reg.active.scriptURL), to = next.scriptURL, t0 = performance.now();
        accepted = true;
        navigator.serviceWorker.addEventListener('controllerchange', async () => {
            await LabDB.put('kv', { from, to, took: performance.now() - t0 }, UPDATE_KEY).catch(() => {});
            location.reload();
        }, { once: true });
        // sw.js runs a handler only when the message brings a port for the reply.
        next.postMessage({ type: 'offline:skip-waiting' }, [new MessageChannel().port2]);
    }

    register({
        id: 'sw-lifecycle',
        group: 'offline',
        title: 'Service worker lifecycle',
        what: 'A worker script sits between the app and the network. A new one installs, waits until the old one is no longer needed, then takes over.',
        where: 'Every current browser',
        docs: 'https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API/Using_Service_Workers',
        support: withWorker(),
        init: async ctx => {
            if (!hasWorker) return;
            const reg = await Lab.registration();
            if (!reg) return;
            watch(reg.installing, ctx);
            reg.addEventListener('updatefound', () => { watch(reg.installing, ctx); repaint(); });
        },
        render: ctx => {
            const slots = h('div', { class: 'wide' });
            repaint = async () => {
                const reg = await Lab.registration();
                slots.replaceChildren(labTable(['Slot', 'Script', 'State'], ['installing', 'waiting', 'active'].map(slot =>
                    [slot, reg?.[slot] ? h('code', {}, scriptName(reg[slot].scriptURL)) : 'empty', reg?.[slot]?.state ?? ''])));
            };
            repaint();
            navigator.serviceWorker.addEventListener('controllerchange', repaint);
            return [slots, ctx.button('Check for an update', async () => {
                const reg = await Lab.activeRegistration();
                const t0 = performance.now();
                await reg.update();
                const took = ms(performance.now() - t0);
                if (reg.installing || reg.waiting) return ctx.line('Found a new version', 'success');
                const { version, started } = await Lab.sw('offline:info');
                ctx.line(`Compared with the server in ${took}: no change`, 'success');
                ctx.prove(`update() found no change after ${took}; ${version} is ${reg.active.state} and running since ${clock(started)}`);
            }, 'primary')];
        }
    });

    register({
        id: 'sw-update',
        group: 'offline',
        title: 'Update with a prompt',
        what: 'Installs the same worker under a new address, which the browser treats as a new version. It waits until you accept it in the banner, then the page reloads.',
        where: 'Every current browser',
        docs: 'https://developer.mozilla.org/en-US/docs/Web/API/ServiceWorkerGlobalScope/skipWaiting',
        support: withWorker(),
        init: async ctx => {
            if (!hasWorker) return;
            offerUpdate(await Lab.registration());
            // Older versions of other tools registered workers for all of /tools/; being theirs is not being controlled.
            let controlled = !!navigator.serviceWorker.controller?.scriptURL.startsWith(Lab.SCOPE);
            navigator.serviceWorker.addEventListener('controllerchange', () => {
                // On the first visit the worker claims an uncontrolled page; that is no update.
                if (controlled && !accepted) {
                    banner?.remove();
                    banner = Lab.banner('PWA Lab was updated in another window.', 'Reload', () => location.reload());
                }
                controlled = true;
            });
            const done = await LabDB.get('kv', UPDATE_KEY);
            if (!done) return;
            await LabDB.delete('kv', UPDATE_KEY);
            if (navigator.serviceWorker.controller?.scriptURL !== done.to) return ctx.line('The page reloaded, but the new worker does not control it', 'warn');
            ctx.prove(`${done.from} handed over to ${scriptName(done.to)} ${ms(done.took)} after "Update now", then the page reloaded`);
        },
        render: ctx => [
            ctx.button('Install a new version', async () => {
                const reg = await navigator.serviceWorker.register(`sw.js?demo=${Date.now()}`, { scope: './', updateViaCache: 'none' });
                const worker = reg.installing ?? reg.waiting;
                ctx.line(`Installing ${scriptName(worker.scriptURL)}`);
                await new Promise((resolve, reject) => {
                    const check = () => worker.state === 'installing' || (worker.state === 'redundant' ? reject(new Error('The installation failed')) : resolve());
                    worker.addEventListener('statechange', check);
                    check();
                });
                ctx.line('Installed and waiting. Accept it in the banner below, or close every window of the app.', 'success');
            }, 'primary')
        ]
    });

    // ---- offline
    const describe = load => load.source === 'network'
        ? `the network${load.preload ? ' (preloaded)' : ''}`
        : `the app cache, because ${load.offline ? 'the network request failed' : `of this: ${load.reason}`}`;

    register({
        id: 'offline-reload',
        group: 'offline',
        title: 'Reload without a network',
        what: 'Switch on airplane mode, then reload. It counts when the worker saw the network fail and answered from its cache.',
        where: 'Every current browser',
        docs: 'https://developer.mozilla.org/en-US/docs/Web/API/Cache',
        support: withWorker(undefined, 'manual'),
        init: ctx => {
            if (!hasWorker) return;
            // Not awaited: on the first visit the worker is still installing.
            Lab.sw('offline:load').then(load => {
                if (load?.source === 'cache' && load.offline) {
                    ctx.prove(`the network request for this page failed; the page and ${load.files} files came from the cache (navigator.onLine: ${navigator.onLine})`);
                }
            }).catch(() => {});
        },
        render: ctx => {
            const status = h('p', {}, 'Asking the worker…');
            const paint = async () => {
                const shell = await Lab.sw('offline:shell');
                const load = await Lab.sw('offline:load');
                status.textContent = `${shell.total - shell.missing.length} of ${shell.total} files stored (${kb(shell.bytes)}). `
                    + (load ? `This page load was answered by ${describe(load)} after ${ms(load.waited)}.` : 'This page load happened before the worker took over.');
                if (shell.missing.length) ctx.line(`Not stored: ${shell.missing.join(', ')}`, 'warn');
            };
            paint().catch(ctx.fail);
            return [status, ctx.button('Reload', () => location.reload(), 'primary')];
        }
    });

    register({
        id: 'offline-fallback',
        group: 'offline',
        title: 'Offline page for unknown addresses',
        what: 'Opens an address the app does not know, with the network switched off for that request. The worker answers with its own page instead of the browser error.',
        where: 'Every current browser',
        docs: 'https://developer.mozilla.org/en-US/docs/Web/API/FetchEvent/respondWith',
        support: withWorker(),
        render: ctx => {
            const place = h('div', { class: 'wide' });
            return [ctx.button('Open an unknown page', async () => {
                await Lab.activeRegistration();
                const { el, loaded } = frame(`demo/no-such-page?offline&n=${Date.now()}`, 'off-frame');
                place.replaceChildren(el);
                await loaded;
                const { title } = el.contentDocument;
                if (!title.startsWith('Offline')) return ctx.line(`Got "${title}" instead of the offline page`, 'error');
                ctx.prove(`demo/no-such-page kept its address and showed "${title}" from the cache`);
            }, 'primary'), place];
        }
    });

    const STRATEGIES = [
        ['cache-only', 'Cache only', 'files stored at installation'],
        ['cache-first', 'Cache first', 'files that never change'],
        ['network-first', 'Network first', 'pages and data that should be current'],
        ['stale-while-revalidate', 'Stale while revalidate', 'fast now, current next time'],
        ['network-only', 'Network only', 'payments, live data']
    ];

    register({
        id: 'caching-strategies',
        group: 'offline',
        title: 'Caching strategies',
        what: 'Asks for the same small file in five ways. Run it twice: the first run fills the cache, the second one uses it. Then act as if offline.',
        where: 'Every current browser',
        docs: 'https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Caching',
        support: withWorker(),
        render: ctx => {
            const place = h('div', { class: 'wide' });
            const offline = h('input', { type: 'checkbox' });
            const seen = {};
            const ask = async ([id, name, use]) => {
                const t0 = performance.now();
                const response = await fetch(`demo/strategy.txt?strategy=${id}${offline.checked ? '&offline' : ''}`);
                const text = await response.text();
                const took = performance.now() - t0;
                const source = response.headers.get('x-lab-source');
                if (source !== 'none') seen[source] = `${name} ${ms(took)}`;
                const fetched = Number(response.headers.get('x-lab-fetched'));
                return [h('span', { title: `Good for ${use}` }, name),
                    { cache: 'cache', network: 'network', none: `no answer: ${text}` }[source] ?? 'no worker', ms(took), fetched ? clock(fetched) : ''];
            };
            return [
                ctx.button('Run all five', async () => {
                    await Lab.activeRegistration();
                    if (!navigator.serviceWorker.controller) return ctx.line('Reload once, so that the worker controls this page', 'warn');
                    const rows = [];
                    for (const plan of STRATEGIES) {   // one after the other, or they would share the wait
                        rows.push(await ask(plan));
                        place.replaceChildren(labTable(['Strategy', 'Answer from', 'Time', 'Copy fetched'], rows));
                    }
                    if (seen.cache && seen.network) ctx.prove(`same file from the cache (${seen.cache}) and from the network (${seen.network})`);
                    else ctx.line(offline.checked ? 'Nothing is stored yet. Run it once online first.' : 'The cache is filled now. Run it again.');
                }, 'primary'),
                ctx.button('Empty the cache', async () => {
                    await caches.delete('pwa-lab-strategies');
                    place.replaceChildren();
                    ctx.line('Emptied');
                }),
                h('label', {}, offline, 'Act as if offline'),
                place
            ];
        }
    });

    register({
        id: 'navigation-preload',
        group: 'offline',
        title: 'Navigation preload',
        what: 'The browser starts loading the page while the worker is still waking up. Without it, the request waits for the worker.',
        where: 'Chrome, Edge, Firefox, Safari 15.4',
        docs: 'https://developer.mozilla.org/en-US/docs/Web/API/NavigationPreloadManager',
        support: withWorker(() => 'navigationPreload' in ServiceWorkerRegistration.prototype),
        render: ctx => {
            const visit = async () => {
                const src = url(`demo/ping.txt?preload=${performance.now()}`);
                const { el, loaded } = frame(src, 'off-hidden');
                document.body.append(el);
                try {
                    await loaded;
                    return await Lab.sw('offline:load', src);
                } finally { el.remove(); }
            };
            return [ctx.button('Compare with and without', async () => {
                const { navigationPreload } = await Lab.activeRegistration();
                const { enabled } = await navigationPreload.getState();
                ctx.line(`Preload is ${enabled ? 'on' : 'off'} for this app`);
                await navigationPreload.enable();
                const on = await visit();
                await navigationPreload.disable();
                const off = await visit().finally(() => navigationPreload.enable());
                ctx.line(`With preload the worker had the page after ${ms(on.waited)}, without after ${ms(off.waited)}`);
                ctx.line('The gain is the start time of the worker, so it shows mostly after a pause.');
                if (on.preload && !off.preload) ctx.prove(`the worker used the preloaded response (${ms(on.waited)}); with preload off it had to fetch (${ms(off.waited)})`);
                else ctx.line(`Preload was ${on.preload ? 'used in both cases' : 'not used'}`, 'warn');
            }, 'primary')];
        }
    });

    // ---- answers made by the worker
    register({
        id: 'streamed-response',
        group: 'offline',
        title: 'Streamed response',
        what: 'The worker puts one answer together from its own text and a cached file, and sends each piece as soon as it has it.',
        where: 'Every current browser',
        docs: 'https://developer.mozilla.org/en-US/docs/Web/API/Streams_API',
        support: withWorker(),
        render: ctx => {
            const box = h('pre', { hidden: true });
            return [ctx.button('Fetch it', async () => {
                await Lab.activeRegistration();
                box.textContent = '';
                box.hidden = false;
                const t0 = performance.now(), times = [];
                const response = await fetch('demo/stream.txt');
                if (!response.ok) throw new Error('No worker answered. Reload once.');
                const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
                for (let part = await reader.read(); !part.done; part = await reader.read()) {
                    times.push(performance.now() - t0);
                    // Pieces sent within the same moment arrive as one.
                    for (const line of part.value.trimEnd().split('\n')) box.append(`${ms(times.at(-1)).padStart(7)}  ${line}\n`);
                }
                if (times.at(-1) - times[0] > 400) ctx.prove(`${times.length} pieces, the first after ${ms(times[0])}, the last after ${ms(times.at(-1))}`);
                else ctx.line('Everything arrived at once, so it was not streamed', 'warn');
            }, 'primary'), box];
        }
    });

    register({
        id: 'synthetic-response',
        group: 'offline',
        title: 'A file that only the worker has',
        what: 'The picture has an ordinary address, but no server ever stored it. The worker draws it on request.',
        where: 'Every current browser',
        docs: 'https://developer.mozilla.org/en-US/docs/Web/API/Response/Response',
        support: withWorker(),
        render: ctx => {
            const place = h('div', { class: 'wide' });
            return [ctx.button('Load the picture', async () => {
                await Lab.activeRegistration();
                const img = h('img', { src: `demo/worker-only.svg?n=${Date.now()}`, alt: 'Picture drawn by the service worker', width: '320', height: '90' });
                place.replaceChildren(img);
                await img.decode();
                const status = await Lab.sw('offline:server-status', 'demo/worker-only.svg');
                if (status === 200) return ctx.line('The server has this file, so it proves nothing', 'warn');
                ctx.prove(`the page shows a ${img.naturalWidth} × ${img.naturalHeight} picture; the server ${status ? `answers ${status}` : 'cannot be reached'} for the same address`);
            }, 'primary'), place];
        }
    });

    register({
        id: 'range-requests',
        group: 'offline',
        title: 'Seeking in stored audio',
        what: 'Players ask for parts of a file. A worker that ignores this can still play a stored sound, but in Chrome you cannot jump in it. Compare both answers.',
        where: 'Every current browser; the difference shows in Chrome and Edge',
        docs: 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Range_requests',
        support: withWorker(),
        render: ctx => {
            const place = h('div', { class: 'wide' });
            const event = (audio, name, limit) => new Promise((resolve, reject) => {
                audio.addEventListener(name, resolve, { once: true });
                audio.addEventListener('error', () => reject(new Error(audio.error?.message || 'The sound did not load')), { once: true });
                setTimeout(resolve, limit);
            });
            const jump = async query => {
                await Lab.sw('offline:ranges');
                const audio = h('audio', { controls: true, preload: 'auto', src: `demo/tone.wav?${query}&n=${Date.now()}` });
                await event(audio, 'loadedmetadata', 5000);
                const end = audio.seekable.length ? audio.seekable.end(0) : 0;
                const seeked = event(audio, 'seeked', 2000);
                audio.currentTime = 15;
                await seeked;
                const answers = await Lab.sw('offline:ranges');
                return { audio, end, at: audio.currentTime, partial: answers.filter(a => a.status === 206).length, answers: answers.length };
            };
            return [ctx.button('Jump to second 15', async () => {
                await Lab.activeRegistration();
                // A browser may refuse media without a partial answer altogether; that is a result too.
                const whole = await jump('whole').catch(() => null);
                const parts = await jump('range');
                const wholeAt = whole ? `${whole.at.toFixed(1)} s` : 'did not play';
                place.replaceChildren(
                    labTable(['Worker answers with', 'Seekable', 'Jump landed at'], [
                        ['whole file (200)', whole ? `${whole.end.toFixed(0)} s` : '', wholeAt],
                        ['requested part (206)', `${parts.end.toFixed(0)} s`, `${parts.at.toFixed(1)} s`]
                    ]), parts.audio);
                if (parts.partial && Math.abs(parts.at - 15) < .5) {
                    ctx.prove(`with ${parts.partial} partial ${parts.partial === 1 ? 'answer' : 'answers'} (206) the jump to 15 s landed at ${parts.at.toFixed(1)} s, with a whole file: ${wholeAt}`);
                } else ctx.line(`${parts.partial} of ${parts.answers} answers were partial, the jump landed at ${parts.at.toFixed(1)} s`, 'warn');
            }, 'primary'), place];
        }
    });

    let routes = null;
    Lab.register({
        id: 'static-routing',
        group: 'offline',
        title: 'Static routing',
        what: 'Rules set at installation tell the browser which requests may skip the worker: straight to the network, straight to a cache, or a race.',
        where: 'Chrome and Edge 123, Safari 27',
        docs: 'https://developer.mozilla.org/en-US/docs/Web/API/InstallEvent/addRoutes',
        support: () => !hasWorker ? withWorker()() : routes === null ? ['no', 'Waiting for the worker'] : routes ? 'ready' : 'no',
        init: ctx => {
            // InstallEvent exists only inside the worker, so the worker has to tell.
            if (hasWorker) Lab.sw('offline:info').then(info => { routes = info.routes; ctx.refresh(); }).catch(() => {});
        },
        render: ctx => {
            if (routes === false) return [];
            const place = h('div', { class: 'wide' });
            const ask = async (name, rule) => {
                const address = url(`demo/route-${name}.txt?n=${Date.now()}`);
                const cache = name === 'cache' && await caches.open('pwa-lab-routes');
                const note = `Stored by the page at ${clock(Date.now())}`;
                if (cache) await cache.put(address, new Response(note));
                const response = await fetch(address);
                const text = (await response.text()).trim();
                if (cache) await cache.delete(address);
                await sleep(50);   // the timing entry is added after the body has been read
                const entry = performance.getEntriesByName(address).at(-1);
                const source = entry?.workerFinalRouterSource ?? entry?.workerFinalSourceType;
                return { rule, text, source, seen: response.headers.has('x-lab-source'), hit: text === note };
            };
            return [ctx.button('Request all four', async () => {
                await Lab.activeRegistration();
                if (!navigator.serviceWorker.controller) return ctx.line('Reload once, so that the worker controls this page', 'warn');
                const all = [await ask('none', 'none'), await ask('network', 'network'), await ask('cache', 'cache'), await ask('race', 'network against worker')];
                place.replaceChildren(labTable(['Rule', 'Worker asked', 'Answer', 'Source'], all.map(r =>
                    [r.rule, r.seen ? 'yes' : 'no', r.text, r.source || 'not reported'])));
                const [none, network, cache] = all;
                if (none.seen && !network.seen && cache.hit && !cache.seen) ctx.prove(`the network rule and the cache rule were answered without the worker (sources: ${network.source || 'not reported'}, ${cache.source || 'not reported'}), a request without a rule went through it`);
                else ctx.line('The rules had no effect here', 'warn');
            }, 'primary'), place];
        }
    });

    register({
        id: 'worker-startup',
        group: 'offline',
        title: 'Worker start time',
        what: 'Browsers stop an idle worker after about 30 seconds. The next request has to wake it, and the timing data shows what that costs.',
        where: 'Every current browser; Firefox reports no start time for requests from scripts',
        docs: 'https://developer.mozilla.org/en-US/docs/Web/API/PerformanceResourceTiming/workerStart',
        support: withWorker(),
        render: ctx => {
            const measure = async () => {
                const address = url(`demo/worker-only.svg?t=${performance.now()}`);
                const t0 = performance.now();
                await (await fetch(address)).text();
                const took = performance.now() - t0;
                await sleep(50);
                const entry = performance.getEntriesByName(address).at(-1);
                const { started } = await Lab.sw('offline:info');
                return { took, started, workerStart: entry?.workerStart ?? 0 };
            };
            const report = (label, m) => ctx.line(`${label}: answer after ${ms(m.took)}, worker running since ${clock(m.started)}`);
            return [
                ctx.button('Time a request', async () => {
                    await Lab.activeRegistration();
                    const [nav] = performance.getEntriesByType('navigation');
                    if (nav.workerStart) ctx.line(`This page load: worker called at ${ms(nav.workerStart)}, first byte at ${ms(nav.responseStart)}`);
                    const now = await measure();
                    report('Request', now);
                    if (now.workerStart) ctx.prove(`workerStart was ${ms(now.workerStart)} after page start, the worker answered in ${ms(now.took)}`);
                    else ctx.line('This browser reports no workerStart for the request', 'warn');
                }, 'primary'),
                ctx.button('Time a cold start (40 s)', async button => {
                    const warm = await measure();
                    const label = button.textContent;
                    for (let left = 40; left; left--) {
                        button.textContent = `Letting it fall asleep, ${left} s`;
                        await sleep(1000);
                    }
                    button.textContent = label;
                    const cold = await measure();
                    report('Warm', warm);
                    report('After the pause', cold);
                    if (cold.started > warm.started) ctx.prove(`waking the worker: ${ms(cold.took)}, against ${ms(warm.took)} while it was running`);
                    else ctx.line('The worker never stopped, something kept it busy (open developer tools do)', 'warn');
                })
            ];
        }
    });

    // ---- windows, tabs and the worker talking to each other
    const secondTab = (ctx, id) => ctx.button('Open a second window', () => { open(`./#${id}`, '_blank', 'noopener'); });

    register({
        id: 'clients-api',
        group: 'offline',
        title: 'Windows seen by the worker',
        what: 'The worker knows every open window of the app and can pass a message from one to another.',
        where: 'Every current browser',
        docs: 'https://developer.mozilla.org/en-US/docs/Web/API/Clients',
        support: withWorker(),
        init: () => {
            if (!hasWorker) return;
            navigator.serviceWorker.addEventListener('message', event => {
                if (event.data?.type !== 'offline:hello') return;
                event.ports[0].postMessage('Hello back');
                const note = Lab.banner(`Another window says: ${event.data.text}`);
                setTimeout(() => note.remove(), 8000);
            });
        },
        render: ctx => {
            const place = h('div', { class: 'wide' });
            const list = async () => {
                const all = await Lab.sw('offline:clients');
                place.replaceChildren(labTable(['Window', 'Shown', ''], all.map(client => [
                    h('code', {}, client.path),
                    `${client.visibilityState}${client.focused ? ', focused' : ''}`,
                    client.me ? 'this one' : h('span', { style: 'display:flex;flex-wrap:wrap;gap:8px' },
                        ctx.button('Say hello', async () => {
                            const answer = await Lab.sw('offline:tell', { id: client.id, text: `hello from the window opened ${clock(performance.timeOrigin)}` });
                            ctx.line(`"${answer.text}" after ${ms(answer.ms)}`, 'success');
                            ctx.prove(`${all.length} windows listed; a message went through the worker to another one and back in ${ms(answer.ms)}`);
                        }),
                        ctx.button('Focus', async () => {
                            try {
                                if (!await Lab.sw('offline:focus', client.id)) throw new Error('it stayed in the background');
                                ctx.line('The other window has the focus', 'success');
                            } catch (err) {
                                ctx.line(`Not allowed from here (${err.message.replace(/\.+$/, '')}). Browsers let a worker focus a window only after a click on a notification.`, 'warn');
                            }
                        }))
                ])));
                if (all.length < 2) ctx.line('Only this window is open. Open a second one, then list again.');
            };
            return [ctx.button('List windows', list, 'primary'), secondTab(ctx, 'clients-api'), place];
        }
    });

    let chat = null;
    const answers = new Map();
    register({
        id: 'broadcast-channel',
        group: 'offline',
        title: 'Broadcast channel',
        what: 'One message reaches the worker and every open window of the app at once. Whoever hears it answers.',
        where: 'Every current browser',
        docs: 'https://developer.mozilla.org/en-US/docs/Web/API/BroadcastChannel',
        support: () => 'BroadcastChannel' in self ? withWorker()() : 'no',
        init: () => {
            if (!('BroadcastChannel' in self)) return;
            chat = new BroadcastChannel('pwa-lab-chat');
            chat.onmessage = ({ data }) => {
                if (data.type === 'ping') chat.postMessage({ type: 'pong', n: data.n, from: `the window opened at ${clock(performance.timeOrigin)}` });
                else answers.get(data.n)?.(data.from);
            };
        },
        render: ctx => [
            ctx.button('Call everyone', async () => {
                await Lab.sw('offline:info');   // a stopped worker does not hear broadcasts
                const n = Math.random(), heard = [];
                const t0 = performance.now();
                answers.set(n, from => {
                    heard.push(from);
                    ctx.line(`${from}, after ${ms(performance.now() - t0)}`, 'success');
                });
                chat.postMessage({ type: 'ping', n });
                await sleep(700);
                answers.delete(n);
                if (heard.length) ctx.prove(`${heard.length} ${heard.length === 1 ? 'answer' : 'answers'} to one message: ${heard.join(', ')}`);
                else ctx.line('Nobody answered', 'warn');
            }, 'primary'),
            secondTab(ctx, 'broadcast-channel')
        ]
    });

    function canTransferStreams() {
        try {
            const stream = new ReadableStream();
            structuredClone(stream, { transfer: [stream] });
            return true;
        } catch { return false; }
    }

    register({
        id: 'transferable-streams',
        group: 'offline',
        title: 'Handing a stream to the worker',
        what: 'The page gives the worker both ends of a stream. The worker changes the text while it is still being written.',
        where: 'Chrome, Edge, Firefox, Safari 27',
        docs: 'https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Transferable_objects',
        support: withWorker(canTransferStreams),
        render: ctx => [ctx.button('Send five words', async () => {
            const words = ['this', 'was', 'lower', 'case', 'text'];
            let sent = 0;
            const source = new ReadableStream({
                async pull(controller) {
                    await sleep(100);
                    if (sent === words.length) controller.close();
                    else controller.enqueue(words[sent++]);
                }
            });
            const back = new TransformStream();
            const done = Lab.sw('offline:shout', { source, sink: back.writable }, [source, back.writable]);
            const reader = back.readable.getReader();
            const heard = [];
            let early = false;
            for (let part = await reader.read(); !part.done; part = await reader.read()) {
                heard.push(part.value);
                early ||= sent < words.length;
            }
            await done;
            const text = heard.join(' ');
            ctx.line(`${words.join(' ')} → ${text}`);
            if (text !== words.join(' ').toUpperCase()) return ctx.line('The worker returned something else', 'error');
            ctx.prove(`${heard.length} pieces came back as "${text}", ${early ? 'the first ones while the page was still writing' : 'after the page had finished writing'}`);
        }, 'primary')]
    });

    const LOCK = 'pwa-lab-demo';
    register({
        id: 'web-locks',
        group: 'offline',
        title: 'Web Locks',
        what: 'Page, worker and other windows take turns with a named lock, so that only one of them writes at a time.',
        where: 'Every current browser',
        docs: 'https://developer.mozilla.org/en-US/docs/Web/API/Web_Locks_API',
        support: withWorker(() => 'locks' in navigator),
        render: ctx => {
            let release = null;
            const hold = h('button', {
                type: 'button', class: 'btn', onclick: () => {
                    if (release) return release();
                    navigator.locks.request(LOCK, { ifAvailable: true }, async lock => {
                        if (!lock) return ctx.line('Another window holds it', 'warn');
                        ctx.line('This window holds it. Try the demo in a second window.');
                        hold.textContent = 'Release';
                        await new Promise(resolve => { release = resolve; });
                        release = null;
                        hold.textContent = 'Hold it';
                        ctx.line('Released');
                    }).catch(ctx.fail);
                }
            }, 'Hold it');
            return [ctx.button('Compete with the worker', async () => {
                let waiting, refused;
                const released = await navigator.locks.request(LOCK, { ifAvailable: true }, async lock => {
                    if (!lock) return null;
                    refused = !(await Lab.sw('offline:lock', { name: LOCK })).got;
                    ctx.line(refused ? 'The page has the lock, the worker was refused' : 'The worker got it although the page has it', refused ? 'info' : 'error');
                    waiting = Lab.sw('offline:lock', { name: LOCK, wait: true });
                    await sleep(1000);
                    return Date.now();
                });
                if (!released) return ctx.line('Somebody holds the lock, release it first', 'warn');
                const { t } = await waiting;
                if (refused && t >= released) ctx.prove(`the worker was refused while the page held the lock and got it ${t - released} ms after the release`);
            }, 'primary'), hold, secondTab(ctx, 'web-locks')];
        }
    });

    register({
        id: 'speculation-rules',
        group: 'offline',
        title: 'Prerendering',
        what: 'The browser loads and runs the next page in the background. Opening it is then instant.',
        where: 'Chrome and Edge',
        docs: 'https://developer.mozilla.org/en-US/docs/Web/API/Speculation_Rules_API',
        support: withWorker(() => HTMLScriptElement.supports?.('speculationrules') && 'prerendering' in document),
        render: ctx => {
            const place = h('span');
            return [ctx.button('Prerender a page', async () => {
                await Lab.activeRegistration();
                const address = url(`demo/prerender.html?n=${Date.now()}`);
                document.head.append(h('script', { type: 'speculationrules' }, JSON.stringify({ prerender: [{ urls: [address], eagerness: 'immediate' }] })));
                place.replaceChildren(h('a', { class: 'btn', href: address }, 'Open it'));
                // The hidden page reports itself through IndexedDB: its broadcasts are held back until it is opened.
                for (let i = 0; i < 20; i++) {
                    await sleep(250);
                    if (await LabDB.get('kv', 'offline-prerender') === address) return ctx.line('The page is loaded and running, hidden. Open it now.', 'success');
                }
                ctx.line('The browser did not start it. Data saver, low memory and a setting for preloading pages all prevent it.', 'warn');
            }, 'primary'), place];
        }
    });

    // ---- connection
    const reach = async () => {
        const t0 = performance.now();
        try {
            await fetch(`demo/ping.txt?${Date.now()}`, { cache: 'no-store' });
            return performance.now() - t0;
        } catch { return null; }
    };

    register({
        id: 'connection-events',
        group: 'offline',
        title: 'Noticing a lost connection',
        what: 'The browser tells the page when the network goes away and comes back. "Online" only means that some network exists, so the page also asks the server.',
        where: 'Every current browser',
        docs: 'https://developer.mozilla.org/en-US/docs/Web/API/Navigator/onLine',
        support: () => Lab.WEB ? 'manual' : ['no', 'Needs a server to ask'],
        init: ctx => {
            if (!Lab.WEB) return;
            for (const name of ['offline', 'online']) {
                addEventListener(name, async () => {
                    const at = clock(Date.now());
                    const took = await reach();
                    const server = took === null ? 'the server cannot be reached' : `the server answered in ${ms(took)}`;
                    ctx.line(`${name}: ${server}`, name === 'online' ? 'success' : 'warn');
                    if ((name === 'online') === (took !== null)) ctx.prove(`"${name}" event at ${at}, and ${server}`);
                });
            }
        },
        render: ctx => [
            h('p', {}, 'Switch airplane mode on, then off again.'),
            ctx.button('Ask the server', async () => {
                const took = await reach();
                ctx.line(`navigator.onLine is ${navigator.onLine}, ${took === null ? 'the server cannot be reached' : `the server answered in ${ms(took)}`}`, took === null ? 'warn' : 'success');
            })
        ]
    });

    register({
        id: 'network-information',
        group: 'offline',
        title: 'Connection quality',
        what: 'The browser estimates how fast the connection is, so that an app can load less on a slow one. The values are rounded on purpose.',
        where: 'Chrome and Edge',
        docs: 'https://developer.mozilla.org/en-US/docs/Web/API/Network_Information_API',
        support: () => navigator.connection ? 'ready' : 'no',
        render: ctx => {
            const { connection } = navigator;
            const read = () => `${connection.effectiveType}, ${connection.downlink} Mbit/s, ${connection.rtt} ms round trip${connection.saveData ? ', data saver on' : ''}${connection.type ? `, over ${connection.type}` : ''}`;
            connection.addEventListener('change', () => ctx.prove(`change event: ${read()}`));
            return [ctx.button('Read the estimate', async () => {
                const took = Lab.WEB ? await reach() : null;
                ctx.prove(`${read()}; ${took === null ? 'the server did not answer' : `a real request took ${ms(took)}`}`);
            }, 'primary')];
        }
    });
})();

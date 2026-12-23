// Registry, rendering and page↔worker plumbing. Feature files call Lab.register(); see docs/pwa-lab.md.
const Lab = (() => {
    const SCOPE = new URL('./', location.href).href;
    const WEB = location.protocol.startsWith('http');
    const DEBUG_KEY = 'pwa-lab_debug_logging_enabled';

    const GROUPS = [
        ['install', 'Install', 'Turning the page into an app'],
        ['launch', 'Launch', 'Ways the operating system hands something to the app'],
        ['window', 'Window', 'What an installed app may do with its own window'],
        ['offline', 'Offline', 'Service worker, caching and updates'],
        ['background', 'Background', 'Work that continues after the page is closed'],
        ['notify', 'Notifications', 'Local notifications and Web Push'],
        ['storage', 'Storage', 'Keeping data on the device'],
        ['device', 'Device', 'System features that make a web app feel native'],
        ['hardware', 'Hardware', 'Talking to things you plug in, pair or hold against the phone'],
        ['media', 'Camera, sound and graphics', 'Capturing, processing and showing media']
    ];

    const STATES = {
        ready: 'Ready',
        manual: 'Do it in the OS',
        install: 'Install first',
        blocked: 'Blocked',
        no: 'Not available here'
    };

    const features = new Map();
    const proofs = new Map();
    const logs = [];
    let filter = 'all';
    let query = '';

    // ---- small DOM helper: strings always become text nodes, shared content is never parsed as HTML
    function h(tag, props = {}, ...children) {
        const el = document.createElement(tag);
        for (const [k, v] of Object.entries(props)) {
            if (v === undefined || v === null || v === false) continue;
            if (k === 'class') el.className = v;
            else if (k === 'dataset') Object.assign(el.dataset, v);
            else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
            else if (k in el && typeof v !== 'string') el[k] = v;
            else el.setAttribute(k, v === true ? '' : v);
        }
        el.append(...children.flat().filter(c => c !== null && c !== undefined && c !== false));
        return el;
    }

    const $ = id => document.getElementById(id);
    const clock = t => new Date(t).toLocaleTimeString('en-GB', { hour12: false });
    const stamp = t => `${clock(t)}.${String(new Date(t).getMilliseconds()).padStart(3, '0')}`;
    const when = t => new Date(t).toDateString() === new Date().toDateString()
        ? clock(t) : `${new Date(t).toLocaleDateString('en-CA')} ${clock(t)}`;

    // ---- debug log
    function debugOn() {
        try { return localStorage.getItem(DEBUG_KEY) !== 'false'; } catch { return true; }
    }

    function log(level, message, detail) {
        if (!debugOn()) return;
        const extra = detail === undefined ? '' : ' ' + (typeof detail === 'string' ? detail : JSON.stringify(detail));
        const entry = { t: Date.now(), level, text: message + extra };
        logs.push(entry);
        if (logs.length > 500) logs.shift();
        const box = $('logLines');
        if (!box) return;
        box.append(logLine(entry));
        while (box.childElementCount > 500) box.firstChild.remove();
        box.scrollTop = box.scrollHeight;
    }

    const logLine = e => h('div', { class: `log-${e.level}` }, `${stamp(e.t)} ${e.text}`);
    const logText = () => logs.map(e => `${stamp(e.t)} [${e.level}] ${e.text}`).join('\n');

    // ---- environment
    function displayMode() {
        // An installed iOS app matches (display-mode: fullscreen), WebKit bug 264218.
        if (navigator.standalone) return 'standalone';
        const modes = ['window-controls-overlay', 'tabbed', 'borderless', 'picture-in-picture', 'fullscreen', 'standalone', 'minimal-ui'];
        return modes.find(m => matchMedia(`(display-mode: ${m})`).matches) ?? 'browser';
    }

    const installed = () => !['browser', 'picture-in-picture', 'fullscreen'].includes(displayMode());

    // A tool that once registered a worker for all of /tools/ would also match here, hence the scope check.
    async function registration() {
        const regs = await navigator.serviceWorker?.getRegistrations() ?? [];
        return regs.find(r => r.scope === SCOPE);
    }

    async function activeRegistration() {
        const found = await registration();
        if (!found) throw new Error('The service worker is not registered (needs https:// or localhost)');
        if (found.active) return found;
        const worker = found.installing ?? found.waiting;
        if (!worker) throw new Error('The service worker failed to install, see the debug log');
        await new Promise((resolve, reject) => {
            const check = () => worker.state === 'activated' ? resolve()
                : worker.state === 'redundant' && reject(new Error('The service worker failed to install'));
            worker.addEventListener('statechange', check);
            check();
        });
        return found;
    }

    async function sw(type, data, transfer = []) {
        const { active } = await activeRegistration();
        const { port1, port2 } = new MessageChannel();
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error(`The worker did not answer "${type}" within 10 s`)), 10000);
            port1.onmessage = ({ data: reply }) => {
                clearTimeout(timer);
                port1.close();
                if ('error' in reply) reject(new Error(reply.error));
                else resolve(reply.result);
            };
            active.postMessage({ type, data }, [port2, ...transfer]);
        });
    }

    // ---- registry
    function register(feature) {
        if (features.has(feature.id)) throw new Error(`Feature "${feature.id}" is registered twice`);
        if (!GROUPS.some(([id]) => id === feature.group)) throw new Error(`Unknown group "${feature.group}"`);
        features.set(feature.id, { ...feature, state: 'no', why: '', opened: false });
    }

    async function prove(id, evidence) {
        if (!features.has(id)) return log('warn', `Proof for unknown feature "${id}"`);
        showProof(await LabDB.prove(id, evidence, 'page', displayMode()));
    }

    function showProof(proof) {
        proofs.set(proof.id, proof);
        log('success', `✓ ${proof.id}: ${proof.evidence}`);
        announce(`${features.get(proof.id)?.title} exercised: ${proof.evidence}`);
        paint(features.get(proof.id));
        summary();
    }

    async function refresh(id) {
        const f = features.get(id);
        if (!f) return;
        try {
            const result = await f.support();
            [f.state, f.why] = Array.isArray(result) ? result : [result === true ? 'ready' : result || 'no', ''];
        } catch (err) {
            [f.state, f.why] = ['no', `${err.name}: ${err.message}`];
        }
        paint(f);
        summary();
    }

    const refreshAll = () => Promise.all([...features.keys()].map(refresh));

    // One region that is always rendered: screen readers skip the first message of a region that appears with it.
    function announce(text) {
        const p = h('p', {}, text);
        $('live').append(p);
        setTimeout(() => p.remove(), 5000);
    }

    function context(f) {
        const line = (text, level = 'info') => {
            announce(typeof text === 'string' ? text : text.textContent);
            f.out.append(h('p', { class: `line ${level}` }, h('time', {}, clock(Date.now())), ' ', text));
            while (f.out.childElementCount > 8) f.out.firstChild.remove();
            log(level, `${f.id}: ${typeof text === 'string' ? text : text.textContent}`);
        };
        const fail = err => {
            // Dismissing a picker, share sheet or prompt is the user's choice, not a failure.
            if (err?.name === 'AbortError') return line(`Cancelled${err.message ? ` (${err.message})` : ''}`, 'warn');
            line(`${err?.name ?? 'Error'}: ${err?.message ?? err}`, 'error');
        };
        return {
            h, line, fail,
            prove: evidence => prove(f.id, evidence),
            refresh: () => refresh(f.id),
            // For effects the page cannot observe itself: only the user's yes counts as proof.
            confirm: (question, evidence) => {
                const answer = yes => {
                    box.remove();
                    if (yes) prove(f.id, `${evidence}, confirmed by you`);
                    else line(`${evidence}: not seen`, 'warn');
                };
                const box = h('p', { class: 'ask' }, question, ' ',
                    h('button', { type: 'button', class: 'btn', onclick: () => answer(true) }, 'Yes'), ' ',
                    h('button', { type: 'button', class: 'btn', onclick: () => answer(false) }, 'No'));
                f.demo.querySelector(':scope > .ask')?.remove();
                f.demo.append(box);
                announce(question);
            },
            // fn runs synchronously inside the click, so APIs that need a user gesture still see one.
            button: (label, fn, kind = '') => {
                // Not b.disabled: that drops the keyboard focus, and it would not come back to the next button.
                const b = h('button', {
                    type: 'button', class: `btn ${kind}`, onclick: async () => {
                        if (b.ariaDisabled === 'true') return;
                        b.ariaDisabled = 'true';
                        try { await fn(b); } catch (err) { fail(err); } finally { b.ariaDisabled = null; }
                    }
                }, label);
                return b;
            }
        };
    }

    // ---- rendering
    function row(f) {
        f.out = h('div', { class: 'out' });
        f.demo = h('div', { class: 'demo' });
        f.badge = h('span', { class: 'state' });
        f.proofEl = h('p', { class: 'proof', hidden: true });
        f.whyEl = h('p', { class: 'why', hidden: true });
        f.el = h('details', { class: 'feature', id: `f-${f.id}` },
            h('summary', {},
                h('span', { class: 'lamp', 'aria-hidden': 'true' }),
                h('span', { class: 'name' }, f.title),
                f.badge),
            h('div', { class: 'body' },
                h('p', { class: 'what' }, f.what),
                f.whyEl, f.demo, f.out, f.proofEl,
                h('p', { class: 'meta' },
                    ...(f.where ? [h('span', {}, f.where), ' '] : []),
                    h('a', { href: f.docs, target: '_blank', rel: 'noopener' }, 'Documentation'))));
        f.el.addEventListener('toggle', async () => {
            if (f.el.open) return openFeature(f);
            try { await f.stop?.(); } catch (err) { f.ctx.fail(err); }
            paint(f);
            summary();
        });
        return f.el;
    }

    function openFeature(f) {
        if (f.opened) return;
        f.opened = true;
        try {
            const nodes = f.render?.(f.ctx, f.demo);
            if (nodes) f.demo.append(...[nodes].flat());
        } catch (err) { f.ctx.fail(err); }
    }

    function paint(f) {
        if (!f.el) return;
        const proof = proofs.get(f.id);
        f.el.dataset.state = f.state;
        f.el.classList.toggle('proven', !!proof);
        f.badge.textContent = proof ? 'Exercised' : STATES[f.state];
        f.whyEl.textContent = f.why;
        f.whyEl.hidden = !f.why;
        f.proofEl.hidden = !proof;
        if (proof) {
            f.proofEl.replaceChildren(h('b', {}, `Exercised ${when(proof.t)}`), ` in ${proof.via}${proof.mode ? ` (${proof.mode})` : ''}: ${proof.evidence}`);
        }
        // An open row stays: it may have just been proven while its camera runs and its Stop button is needed.
        f.el.hidden = !matches(f) && !f.el.open;
    }

    const matches = f => ({
        all: true,
        todo: !proofs.has(f.id) && f.state !== 'no',
        done: proofs.has(f.id),
        no: f.state === 'no' && !proofs.has(f.id)
    })[filter] && `${f.id} ${f.title} ${f.what}`.toLowerCase().includes(query);

    function show(newFilter, newQuery) {
        filter = newFilter;
        query = newQuery.trim().toLowerCase();
        for (const b of document.querySelectorAll('[data-filter]')) b.setAttribute('aria-pressed', b.dataset.filter === filter);
        if ($('search').value !== newQuery) $('search').value = newQuery;
        for (const f of features.values()) {
            if (!matches(f)) f.el.open = false;
            paint(f);
        }
        summary();
    }

    function summary() {
        const list = [...features.values()];
        const done = list.filter(f => proofs.has(f.id)).length;
        const reachable = list.filter(f => f.state !== 'no' || proofs.has(f.id)).length;
        $('count').textContent = done;
        $('total').textContent = `of ${reachable} exercised on this device`;
        const missing = list.length - reachable;
        $('unsupported').textContent = missing ? `${missing} more not available here` : '';
        $('bar').max = reachable || 1;
        $('bar').value = done;
        for (const [id] of GROUPS) {
            const section = $(`g-${id}`);
            if (!section) continue;
            const own = list.filter(f => f.group === id);
            section.hidden = own.every(f => f.el.hidden);
            const link = $(`j-${id}`);
            link.hidden = section.hidden;
            link.lastChild.textContent = `${own.filter(f => proofs.has(f.id)).length}/${own.length}`;
        }
        $('nothing').hidden = list.some(f => !f.el.hidden);
    }

    async function environment() {
        const reg = await registration().catch(() => null);
        const worker = !WEB ? 'needs https' : reg?.waiting ? 'update waiting' : reg?.active ? 'active' : reg ? 'installing' : 'none';
        $('env').replaceChildren(...[
            ['Window', displayMode()],
            ['Worker', worker],
            ['Network', navigator.onLine ? 'online' : 'offline'],
            ['Notifications', globalThis.Notification?.permission ?? 'not available']
        ].map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v))));
    }

    function report() {
        const cell = s => String(s).replaceAll('|', '\\|').replaceAll('\n', ' ');
        const rows = [...features.values()].map(f => {
            const p = proofs.get(f.id);
            return `| ${GROUPS.find(([id]) => id === f.group)[1]} | ${cell(f.title)} | ${STATES[f.state]} | ${p ? cell(`${when(p.t)}: ${p.evidence}`) : ''} |`;
        });
        return `# PWA Lab report\n\n- Date: ${new Date().toISOString()}\n- Browser: ${navigator.userAgent}\n- Window: ${displayMode()}\n\n`
            + `| Group | Feature | State | Exercised |\n|---|---|---|---|\n${rows.join('\n')}\n`;
    }

    function banner(text, label, fn) {
        const el = h('div', { class: 'banner', role: 'status' }, h('span', {}, text),
            label && h('button', { type: 'button', class: 'btn primary', onclick: () => { el.remove(); fn(); } }, label),
            h('button', { type: 'button', class: 'btn', 'aria-label': 'Dismiss', onclick: () => el.remove() }, '✕'));
        $('banners').append(el);
        return el;
    }

    function css(text) { document.head.append(h('style', {}, text)); }

    function download(name, text, type = 'text/plain') {
        const a = h('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name });
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    }

    // The origin belongs to every tool on it: delete by our own names only, never clear() or a blanket loop.
    async function reset() {
        // Hooks first: some of them need the worker's registration. One that fails must not stop the rest.
        for (const f of features.values()) {
            try { await f.reset?.(); } catch (err) { log('error', `Reset of ${f.id} failed: ${err.message}`); }
        }
        const reg = WEB ? await registration() : null;
        // Asked only if this app ever subscribed: in Playwright's WebKit the question freezes the whole page.
        if (await LabDB.get('kv', 'push-since').catch(() => null)) {
            const push = await reg?.pushManager?.getSubscription();
            await push?.unsubscribe();
        }
        await reg?.unregister();
        for (const name of await globalThis.caches?.keys() ?? []) {
            if (name.startsWith('pwa-lab-')) await caches.delete(name);
        }
        for (const key of Object.keys(localStorage)) {
            if (key.startsWith('pwa-lab_')) localStorage.removeItem(key);
        }
        await LabDB.drop();
    }

    function onChannel({ data }) {
        if (data.type === 'proof') showProof(data.proof);
        if (data.type === 'event') log('info', `worker ${data.entry.kind}: ${data.entry.text}`);
        dispatchEvent(new CustomEvent('lab:worker', { detail: data }));
    }

    async function start() {
        for (const f of features.values()) f.ctx = context(f);
        for (const [id, title, lead] of GROUPS) {
            const list = [...features.values()].filter(f => f.group === id);
            if (!list.length) continue;
            $('jump').append(h('a', { id: `j-${id}`, href: `#g-${id}` }, `${title} `, h('span')));
            $('groups').append(h('section', { id: `g-${id}`, 'aria-labelledby': `h-${id}` },
                h('h2', { id: `h-${id}` }, title), h('p', { class: 'lead' }, lead), ...list.map(row)));
        }
        wire();

        if (WEB && 'serviceWorker' in navigator) {
            new BroadcastChannel('pwa-lab').onmessage = onChannel;
            try {
                // Only once: the browser looks for updates on its own, and register() waits for that check. On a
                // hanging network the whole app would wait with it. Registering again would also undo the update demo.
                if (!await registration()) {
                    await Promise.race([
                        navigator.serviceWorker.register('sw.js', { scope: './', updateViaCache: 'none' }),
                        new Promise(resolve => setTimeout(resolve, 3000))
                    ]);
                }
            } catch (err) { log('error', `Service worker registration failed: ${err.message}`); }
        }
        try {
            for (const p of await LabDB.all('proofs')) proofs.set(p.id, p);
        } catch (err) { log('error', `IndexedDB is not available: ${err.message}`); }

        for (const f of features.values()) {
            try { await f.init?.(f.ctx); } catch (err) { f.ctx.fail(err); }
        }
        await refreshAll();
        await environment();
        openFromHash();
        document.documentElement.dataset.ready = 'true';
    }

    function openFromHash() {
        const f = features.get(location.hash.slice(1).replace(/^f-/, ''));
        if (!f) return;
        if (f.el.hidden) show('all', '');
        f.el.open = true;
        f.el.scrollIntoView({ block: 'center' });
    }

    function wire() {
        for (const b of document.querySelectorAll('[data-filter]')) {
            b.addEventListener('click', () => show(b.dataset.filter, $('search').value));
        }
        $('search').addEventListener('input', e => show(filter, e.target.value));
        $('reportCopy').addEventListener('click', async () => {
            await navigator.clipboard.writeText(report());
            banner('Report copied as Markdown');
        });
        $('reportSave').addEventListener('click', () => download('pwa-lab-report.md', report(), 'text/markdown'));
        $('reset').addEventListener('click', async () => {
            if (!confirm('Delete everything PWA Lab stored here: its worker, caches, database and exercise record? Other tools are not touched. Permissions stay, the browser only lets you revoke them in its site settings.')) return;
            await reset();
            location.replace('./');
        });

        const box = $('debugToggle');
        box.checked = debugOn();
        box.addEventListener('change', () => localStorage.setItem(DEBUG_KEY, box.checked));
        $('logCopy').addEventListener('click', () => navigator.clipboard.writeText(logText()));
        $('logClear').addEventListener('click', () => { logs.length = 0; $('logLines').replaceChildren(); });
        $('logSave').addEventListener('click', () => download('pwa-lab-log.txt', logText()));
        $('logLines').append(...logs.map(logLine));

        addEventListener('hashchange', openFromHash);
        for (const name of ['online', 'offline', 'focus']) addEventListener(name, environment);
        for (const m of ['standalone', 'window-controls-overlay', 'minimal-ui', 'tabbed', 'fullscreen']) {
            matchMedia(`(display-mode: ${m})`).addEventListener('change', () => { environment(); refreshAll(); });
        }
        navigator.serviceWorker?.addEventListener('controllerchange', environment);
    }

    addEventListener('error', e => log('error', `Uncaught: ${e.message}`));
    addEventListener('unhandledrejection', e => log('error', `Unhandled: ${e.reason?.message ?? e.reason}`));

    return {
        SCOPE, WEB, features, h, log, css, banner, download, displayMode, installed, report, reset, environment,
        register, prove, refresh, refreshAll, registration, activeRegistration, sw, start
    };
})();

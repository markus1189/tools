// Everything the operating system can hand to the app. LabOS comes from install.js.
(() => {
    const { h } = Lab;
    const { os, browser, chromium, desktop } = LabOS;
    const SATELLITE = '../pwa-lab-satellite/';
    const NOTE_TYPE = 'application/vnd.pwalab.note+json';
    const OWN_KEYS = ['from', 'uri', 'error'];

    // ---- where this page load came from
    const ROWS = { share: 'share-target', file: 'file-handler', protocol: 'protocol-handler', 'protocol-js': 'register-protocol', note: 'note-taking', link: 'link-capturing' };

    function parse(href) {
        const url = new URL(href);
        const from = url.searchParams.get('from') ?? '';
        const shortcut = from.startsWith('shortcut-') ? from.slice(9) : '';
        const own = shortcut || Object.hasOwn(ROWS, from);       // other files use other values of `from`
        // The system puts a link behind the #, so that it is not sent to the web server with the page request.
        const uri = new URLSearchParams(url.hash.slice(1)).get('uri') ?? url.searchParams.get('uri') ?? '';
        return {
            href, shortcut, from: own ? from : '', row: shortcut ? url.hash.slice(1) : ROWS[from],
            uri, failed: url.searchParams.has('error')
        };
    }

    const start = parse(location.href);

    function cleanAddress() {
        if (!start.from) return;
        const url = new URL(start.href);
        for (const key of OWN_KEYS) url.searchParams.delete(key);
        if (start.row) url.hash = start.row;        // Lab.start() opens the row named by the hash
        history.replaceState(history.state, '', url);
    }

    function openRow(id) {
        const el = Lab.features.get(id)?.el;
        if (!el) return;
        el.hidden = false;
        el.open = true;
        el.scrollIntoView({ block: 'center' });
    }

    // The parameters alone prove nothing: anyone can type them into the address bar.
    function claim(ctx, evidence) {
        if (Lab.installed()) return ctx.prove(evidence);
        ctx.line('The address looks like a launch, but this is a browser tab and not the installed app, so it does not count.', 'warn');
    }

    const needsInstall = how => Lab.installed() ? ['manual', how] : ['install', `Install the app first. Then: ${how}`];
    const kb = n => n < 1000 ? `${n} bytes` : n < 1e6 ? `${Math.round(n / 1000)} kB` : `${(n / 1e6).toFixed(1)} MB`;
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

    Lab.css(`
        .la-item { border: 1px solid var(--border); border-radius: 10px; padding: 12px; display: grid; gap: 8px; min-width: 0; }
        .la-item > * { min-width: 0; overflow-wrap: anywhere; }
        .la-item header { display: flex; justify-content: space-between; align-items: center; gap: 8px; color: var(--muted); font-size: .85rem; }
        .la-item img { max-height: 220px; justify-self: start; }
        .la-file { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; font-size: .9rem; }
        .la-file span { flex: 1 1 12ch; }
        .la-link { display: inline-flex; align-items: center; text-decoration: none; }
        .la-list { display: grid; gap: 8px; }
        .la-list ul { padding-left: 1.2em; }
    `);

    // ---- inbox
    const VIA = { share: 'Shared', file: 'File opened', protocol: 'Link opened', page: 'Posted by a web page' };
    let drawInbox = async () => {};

    async function deliver(entry) {
        const n = await LabDB.put('inbox', { t: Date.now(), title: '', text: '', url: '', files: [], ...entry });
        drawInbox().catch(err => Lab.log('error', `Inbox: ${err.message}`));
        return n;
    }

    const newest = async (...via) => (await LabDB.all('inbox')).filter(e => via.includes(e.via)).pop();

    function fileView(file) {
        const parts = [h('div', { class: 'la-file' },
            h('span', {}, `${file.name || 'unnamed'}, ${kb(file.size)}`),
            h('button', { type: 'button', class: 'btn', onclick: () => {
                // As octet-stream: a shared HTML file must never open as a page of this origin.
                const href = URL.createObjectURL(new Blob([file], { type: 'application/octet-stream' }));
                h('a', { href, download: file.name || 'file' }).click();
                setTimeout(() => URL.revokeObjectURL(href), 10000);
            } }, 'Save'))];
        if (file.type.startsWith('image/')) {
            const src = URL.createObjectURL(file);
            const done = () => URL.revokeObjectURL(src);
            parts.unshift(h('img', { src, alt: file.name, onload: done, onerror: done }));
        } else if (/^text\/|json/.test(file.type) || /\.(md|txt|pwalab)$/i.test(file.name)) {
            const pre = h('pre', {}, '…');
            file.slice(0, 2000).text().then(t => { pre.textContent = t || '(empty)'; }, err => { pre.textContent = err.message; });
            parts.push(pre);
        }
        return parts;
    }

    function linkOrText(value) {
        const url = URL.canParse?.(value) ? new URL(value) : null;
        // Shared text decides this address; javascript: and friends stay text.
        return url && ['http:', 'https:'].includes(url.protocol)
            ? h('a', { href: url.href, target: '_blank', rel: 'noopener noreferrer' }, value) : h('span', {}, value);
    }

    function itemView(ctx, entry, remove) {
        return h('div', { class: 'la-item wide' },
            h('header', {}, `${VIA[entry.via] ?? entry.via}, ${new Date(entry.t).toLocaleString('en-GB')}`,
                remove && ctx.button('Delete', remove, 'danger')),
            entry.title && h('b', {}, entry.title),
            entry.text && h('pre', {}, entry.text),
            entry.url && linkOrText(entry.url),
            ...(entry.files ?? []).flatMap(fileView));
    }

    // A slot that shows the newest inbox entry of one kind inside the row it belongs to.
    function slot(ctx, ...via) {
        const box = h('div', { class: 'la-list wide', hidden: true });
        const draw = async () => {
            const entry = await newest(...via);
            box.hidden = !entry;
            box.replaceChildren(...entry ? [itemView(ctx, entry)] : []);
        };
        addEventListener('lab:worker', e => { if (e.detail.entry?.kind === 'share') draw().catch(ctx.fail); });
        draw().catch(ctx.fail);
        return { box, draw };
    }

    // ---- launchQueue: one consumer per page, so it serves several rows
    const launches = [];
    let drawLaunches = () => {};
    const WINDOW_KEY = 'pwa-lab_window';

    // sessionStorage lives as long as the window, so it can tell a reused window from a new one.
    function countLaunch() {
        let seen = null;
        try { seen = JSON.parse(sessionStorage.getItem(WINDOW_KEY)); } catch { /* blocked or damaged: start over */ }
        const now = { opened: seen?.opened ?? Date.now(), launches: (seen?.launches ?? 0) + 1 };
        try { sessionStorage.setItem(WINDOW_KEY, JSON.stringify(now)); } catch { /* storage blocked */ }
        return now;
    }

    async function onLaunch(params) {
        const reloaded = performance.getEntriesByType('navigation')[0]?.type === 'reload';
        if (reloaded && !launches.length && params.targetURL === start.href) return;    // before Chrome 146 a reload repeats the launch
        const files = [...params.files ?? []];
        const target = params.targetURL ? new URL(params.targetURL) : null;
        const path = target ? `./${target.href.slice(Lab.SCOPE.length)}`.replace(/([?&#]uri=)[^&#]*/, '$1…') : 'no address';
        launches.push({ t: Date.now(), path, files: files.map(f => f.name) });
        drawLaunches();
        Lab.log('info', `Launch: ${path}, ${plural(files.length, 'file')}`);

        if (Lab.installed()) {
            const { opened, launches: n } = countLaunch();
            await Lab.prove('launch-queue', `The launch brought ${path}${files.length ? ` and ${plural(files.length, 'file')}` : ''}`);
            if (n > 1) {
                await Lab.prove('launch-handler', `Launch ${n} reused the window opened at ${new Date(opened).toLocaleTimeString('en-GB')} instead of opening a second one`);
            }
        }
        if (files.length) await openFiles(files);
    }

    Lab.register({
        id: 'launch-queue',
        group: 'launch',
        title: 'Launch details',
        what: 'Each start of the installed app hands the page a small record: the address it was started with, and any files.',
        where: 'Chrome and Edge on desktop',
        docs: 'https://developer.mozilla.org/en-US/docs/Web/API/LaunchQueue',
        support: () => !('launchQueue' in window) ? 'no'
            : !desktop ? ['no', 'On Android the browser does this only for apps from the Play Store.']
            : needsInstall('start the app from its icon.'),
        init: () => {
            globalThis.launchQueue?.setConsumer(params => onLaunch(params).catch(err => Lab.log('error', `Launch failed: ${err.message}`)));
            cleanAddress();
        },
        render: () => {
            const list = h('div', { class: 'la-list wide' });
            drawLaunches = () => list.replaceChildren(launches.length
                ? h('ul', {}, ...launches.map(l => h('li', {}, `${new Date(l.t).toLocaleTimeString('en-GB')}  ${l.path}${l.files.length ? ` with ${l.files.join(', ')}` : ''}`)))
                : h('p', {}, 'This page load was not started by the operating system.'));
            drawLaunches();
            return list;
        }
    });

    Lab.register({
        id: 'launch-handler',
        group: 'launch',
        title: 'One window instead of many',
        what: 'The manifest decides whether a second start opens another window or reuses the open one. PWA Lab reuses its window and loads the new address in it.',
        where: 'Chrome and Edge on desktop. On Android web apps always have one window.',
        docs: 'https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Manifest/Reference/launch_handler',
        support: () => !('LaunchParams' in window && 'targetURL' in LaunchParams.prototype) || !desktop ? 'no'
            : needsInstall('leave this window open and start the app again, for example with a shortcut on its icon.'),
        render: () => h('p', {}, 'The ', h('a', { href: SATELLITE, target: '_blank', rel: 'noopener' }, 'Lab Satellite'),
            ' shows the other way: it only comes to the front and keeps what you typed.')
    });

    // ---- shortcuts
    Lab.register({
        id: 'shortcuts',
        group: 'launch',
        title: 'Shortcuts on the app icon',
        what: 'Right-click the app icon, or press and hold it on Android, and jump straight to one part of the app.',
        where: 'Chromium browsers on desktop and Android, Safari on macOS',
        docs: 'https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Manifest/Reference/shortcuts',
        support: () => !chromium && os !== 'macos' || browser === 'firefox' ? 'no'
            : needsInstall(`${os === 'android' ? 'press and hold' : 'right-click'} the app icon and pick a shortcut.`),
        init: ctx => start.shortcut && claim(ctx, `Started from the shortcut “${start.shortcut}”`),
        render: () => {
            const list = h('ul');
            if (Lab.WEB) {
                fetch('manifest.webmanifest').then(r => r.json()).then(m => list.append(...m.shortcuts.map(s =>
                    h('li', {}, h('b', {}, s.name), `: ${s.description}`)))).catch(() => {});
            }
            return h('div', { class: 'la-list wide' }, list);
        }
    });

    // ---- share target
    async function shareArrived(ctx) {
        if (start.failed) {
            const reason = (await LabDB.all('events')).filter(e => e.feature === 'share-target').pop()?.text;
            return ctx.line(`A share arrived, but the worker could not store it. ${reason ?? ''}`, 'error');
        }
        const entry = await newest('share', 'page');
        const seen = await LabDB.get('kv', 'launch-share-seen') ?? 0;
        if (!entry || entry.n <= seen) return ctx.line('The address says a share arrived, but the inbox has nothing new.', 'warn');
        await LabDB.put('kv', entry.n, 'launch-share-seen');
        if (entry.via === 'page') return ctx.line('A web page posted this, not the share sheet, so it does not count.', 'warn');
        if (!Lab.installed()) return claim(ctx, '');
        openRow('share-target');
        ctx.confirm('Did you just share this from another app?', `Received ${entry.summary} from the share sheet`);
    }

    Lab.register({
        id: 'share-target',
        group: 'launch',
        title: 'Receive shares',
        what: 'The app appears in the share sheet of other apps and takes text, links, pictures and files. The service worker receives them, so this works offline too.',
        where: 'Chromium browsers on Android and ChromeOS, Edge on Windows',
        docs: 'https://developer.chrome.com/docs/capabilities/web-apis/web-share-target',
        support: () => !chromium || ['linux', 'macos'].includes(os) ? ['no', Lab.WEB ? 'This system does not offer web apps in its share sheet. The test below still runs the worker’s part.' : '']
            : needsInstall('share a photo or a link from another app and pick PWA Lab.'),
        init: ctx => start.from === 'share' && shareArrived(ctx),
        render: ctx => {
            const { box, draw } = slot(ctx, 'share', 'page');
            return [
                ctx.button('Send the worker a test share', async () => {
                    if (!(await Lab.activeRegistration()).active || !navigator.serviceWorker.controller) {
                        throw new Error('The worker does not control this page yet. Reload once and try again.');
                    }
                    const form = new FormData();
                    form.set('title', 'Test share');
                    form.set('text', 'Sent by the page itself, in the same form the share sheet uses.');
                    form.set('url', location.origin + location.pathname);
                    form.append('files', new File([await (await fetch('icons/icon-192.png')).blob()], 'icon-192.png', { type: 'image/png' }));
                    const before = (await newest('page'))?.n ?? 0;
                    const res = await fetch('./share', { method: 'POST', body: form, redirect: 'manual' });
                    if (res.type !== 'opaqueredirect') throw new Error(`Expected a redirect, got HTTP ${res.status}`);
                    if (((await newest('page'))?.n ?? 0) <= before) throw new Error('The worker answered but stored nothing, the debug log says why');
                    await draw();
                    ctx.line('The worker stored it and answered with a redirect. A real share still has to come from another app to count.', 'success');
                }),
                box
            ];
        }
    });

    // ---- files
    const opened = [];      // { handle, file, note }: note is the parsed JSON, or null if the file is no intact note
    let drawFiles = () => {};

    async function readHandle(handle, copy) {
        // After a reload the handle comes from the database without its permission; the inbox copy fills in.
        const permission = await handle.queryPermission?.({ mode: 'read' }) ?? 'granted';
        const file = copy && permission !== 'granted' ? copy : await handle.getFile();
        let note = null;
        // fatal: file.text() would replace foreign bytes, and saving would then destroy them.
        try { note = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())); } catch { /* shown, not edited */ }
        return { handle, file, note: typeof note?.text === 'string' ? note : null };
    }

    async function openFiles(handles) {
        opened.splice(0, Infinity, ...await Promise.all(handles.map(handle => readHandle(handle))));
        for (const { handle, file } of opened) {
            await deliver({ via: 'file', title: file.name, files: [file], handles: [handle] });
        }
        drawFiles();
        openRow('file-handler');
        if (Lab.installed()) {
            await Lab.prove('file-handler', `Opened ${plural(opened.length, 'file')} (${opened.map(o => kb(o.file.size)).join(', ')}) from the operating system`);
        }
    }

    async function saveBack(ctx, item, area) {
        const text = area.value;
        if (text === area.defaultValue) return ctx.line('Nothing changed, so nothing was written');
        const permission = await item.handle.requestPermission?.({ mode: 'readwrite' }) ?? 'granted';
        if (permission !== 'granted') return ctx.line('No permission to change the file', 'warn');
        const onDisk = await item.handle.getFile();
        if (onDisk.lastModified !== item.file.lastModified || onDisk.size !== item.file.size) {
            return ctx.line('The file has changed on disk since it was read, so nothing was written. Copy your text and open the file again.', 'warn');
        }
        const note = { ...item.note, text, saved: new Date().toISOString() };
        const content = `${JSON.stringify(note, null, 2)}\n`;
        const out = await item.handle.createWritable();
        await out.write(content);
        await out.close();
        const file = await item.handle.getFile();
        if (await file.text() !== content) throw new Error('The file does not contain what was just written');
        Object.assign(item, { file, note });
        area.defaultValue = text;
        ctx.line(`Saved ${kb(file.size)}`, 'success');
        if (Lab.installed()) ctx.prove(`Opened a file from the operating system, wrote ${kb(file.size)} back and read the same text again`);
    }

    const noteFile = (title, text) => `${JSON.stringify({ format: 'pwalab-note', title, text, saved: new Date().toISOString() }, null, 2)}\n`;

    Lab.register({
        id: 'file-handler',
        group: 'launch',
        title: 'Open files',
        what: 'A double-click on a .pwalab note opens it here, and changes go back into the same file.',
        where: 'Chrome and Edge on desktop',
        docs: 'https://developer.chrome.com/docs/capabilities/web-apis/file-handling',
        support: () => !('LaunchParams' in window && 'files' in LaunchParams.prototype) || !desktop ? 'no'
            : needsInstall('save the sample note and open it from your file manager.'),
        init: ctx => start.from === 'file' && !('launchQueue' in window)
            && ctx.line('The address says a file was opened, but this browser hands over no files.', 'warn'),
        render: ctx => {
            const box = h('div', { class: 'la-list wide' });
            drawFiles = () => box.replaceChildren(...opened.map(item => {
                if (!item.note) return h('div', { class: 'la-item' }, h('p', {}, 'Not an intact .pwalab note, so it can only be viewed here.'), ...fileView(item.file));
                const area = h('textarea', { rows: 8, 'aria-label': `Content of ${item.file.name}` }, item.note.text);
                return h('div', { class: 'la-item' },
                    h('header', {}, `${item.file.name}, ${kb(item.file.size)}`), item.note.title && h('b', {}, String(item.note.title)), area,
                    h('div', {}, ctx.button('Save to the same file', () => saveBack(ctx, item, area), 'primary')));
            }));
            const restore = async () => {
                const last = await newest('file');
                const items = await Promise.all((last?.handles ?? []).map((handle, i) => readHandle(handle, last.files[i])));
                if (!opened.length) opened.push(...items);
                drawFiles();
            };
            restore().catch(ctx.fail);
            return [ctx.button('Download a sample note', () => {
                Lab.download('sample.pwalab', noteFile('Sample note', 'Open this file from your file manager, change this text and save it.'), NOTE_TYPE);
                ctx.line('Now open sample.pwalab from your downloads folder');
            }), box];
        }
    });

    // ---- links with an own scheme
    // "web+pwalab:a%20b" → "a b"
    function payload(uri) {
        const raw = uri.slice(uri.indexOf(':') + 1);
        try { return decodeURIComponent(raw); } catch { return raw; }
    }

    async function protocolArrived(ctx) {
        if (!/^web\+pwalab:/i.test(start.uri)) return ctx.line('The address holds no web+pwalab link', 'warn');
        // Any page can link to this address, and only the installed app gets it from the system.
        if (Lab.installed()) await deliver({ via: 'protocol', title: start.uri.slice(0, 200), text: payload(start.uri) });
        await claim(ctx, `A web+pwalab link with ${payload(start.uri).length} characters started the app`);
    }

    Lab.register({
        id: 'protocol-handler',
        group: 'launch',
        title: 'Open own links',
        what: 'Links that begin with web+pwalab: start the app, from any program on the computer.',
        where: 'Chrome and Edge on desktop',
        docs: 'https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Manifest/Reference/protocol_handlers',
        support: () => !chromium || !desktop ? 'no' : needsInstall('open the link below, or run the command in a terminal.'),
        init: ctx => start.from === 'protocol' && protocolArrived(ctx),
        render: ctx => {
            const command = { windows: 'start', macos: 'open' }[os] ?? 'xdg-open';
            const link = h('a', { class: 'btn la-link' }, '');
            const pre = h('pre', {});
            const input = h('input', { type: 'text', value: 'hello from outside', 'aria-label': 'Text in the link', oninput: () => update() });
            const update = () => {
                link.href = `web+pwalab:${encodeURIComponent(input.value)}`;
                link.textContent = 'Open the link';
                pre.textContent = `${command} "${link.getAttribute('href')}"`;
            };
            update();
            const { box } = slot(ctx, 'protocol');
            return [input, link, pre, box];
        }
    });

    const JS_SCHEME = 'web+pwalabjs';
    // URL() leaves the %s alone, and the browser insists on it.
    const jsHandler = () => new URL('./?from=protocol-js&uri=%s', Lab.SCOPE).href;

    async function schemeArrived(ctx) {
        const token = await LabDB.get('kv', 'launch-scheme-token');
        if (!token || start.uri !== `${JS_SCHEME}:${token}`) return ctx.line('What arrived is not the link made here', 'warn');
        await LabDB.delete('kv', 'launch-scheme-token');
        await ctx.prove(`The browser routed ${start.uri} to this page`);
    }

    Lab.register({
        id: 'register-protocol',
        group: 'launch',
        title: 'Claim links from script',
        what: 'The older way, without installing: the page asks the browser to send web+pwalabjs: links to it. The browser asks you once.',
        where: 'Firefox, and Chromium browsers on desktop',
        docs: 'https://developer.mozilla.org/en-US/docs/Web/API/Navigator/registerProtocolHandler',
        support: () => Lab.WEB && 'registerProtocolHandler' in navigator ? 'ready' : 'no',
        init: ctx => start.from === 'protocol-js' && schemeArrived(ctx),
        render: ctx => Lab.WEB && 'registerProtocolHandler' in navigator ? [
            ctx.button('1. Ask to handle the links', () => {
                navigator.registerProtocolHandler(JS_SCHEME, jsHandler());
                ctx.line('Asked. Allow it in the address bar if the browser wants to know, then follow the link. The page is not told your answer.');
            }, 'primary'),
            ctx.button('2. Follow a test link', async () => {
                // One use only, so that a copied address can't pass as a routed link.
                const token = [...crypto.getRandomValues(new Uint8Array(6))].map(b => b.toString(16).padStart(2, '0')).join('');
                await LabDB.put('kv', token, 'launch-scheme-token');
                location.href = `${JS_SCHEME}:${token}`;
                ctx.line('If nothing opens, the browser has not been given the permission yet.');
            }),
            'unregisterProtocolHandler' in navigator && ctx.button('Give the links back', () => {
                navigator.unregisterProtocolHandler(JS_SCHEME, jsHandler());
                ctx.line('No longer registered', 'success');
            })
        ].filter(Boolean) : [],
        reset: () => navigator.unregisterProtocolHandler?.(JS_SCHEME, jsHandler())
    });

    // ---- web links
    Lab.register({
        id: 'link-capturing',
        group: 'launch',
        title: 'Web links open the app',
        what: 'When the app is installed, an ordinary link to one of its pages can open the app window instead of a browser tab.',
        where: 'Chrome and Edge on desktop (139 or later), Chrome on Android',
        docs: 'https://developer.chrome.com/docs/capabilities/pwa-navigation-management',
        support: () => !chromium ? 'no' : needsInstall('open the Lab Satellite in a browser tab and follow its link to PWA Lab.'),
        init: ctx => start.from === 'link' && (Lab.installed()
            ? ctx.prove('An ordinary web link opened this app window')
            : ctx.line('The link opened a browser tab: the app is not installed, or opening links is switched off for it in the browser’s app settings.', 'warn')),
        render: () => [
            h('a', { class: 'btn la-link', href: SATELLITE, target: '_blank', rel: 'noopener' }, 'Lab Satellite'),
            // Inside the app window this link would stay in the app and prove nothing.
            !Lab.installed() && h('a', { class: 'btn la-link', href: './?from=link', target: '_blank', rel: 'noopener' }, 'Link from this tab')
        ].filter(Boolean)
    });

    // ---- notes
    let noteBox = null;

    Lab.register({
        id: 'note-taking',
        group: 'launch',
        title: 'New note',
        what: 'ChromeOS can start a web app as its note-taking app, from the stylus menu or the lock screen. The “New note” shortcut opens the same editor everywhere.',
        where: 'ChromeOS',
        docs: 'https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Manifest/Reference/note_taking',
        support: () => os === 'chromeos' ? needsInstall('choose PWA Lab as note-taking app in the stylus settings and start a note from the stylus menu.')
            : ['no', 'Only ChromeOS starts note-taking apps. The editor below works anyway.'],
        init: ctx => start.from === 'note' && claim(ctx, 'Started with the address for new notes'),
        render: ctx => {
            noteBox = h('textarea', { rows: 5, 'aria-label': 'Note', placeholder: 'Your note stays here until you change it',
                oninput: () => LabDB.put('kv', noteBox.value, 'launch-note').catch(ctx.fail) });
            LabDB.get('kv', 'launch-note').then(text => {
                if (!noteBox.value) noteBox.value = text ?? '';
                if (start.from === 'note' || start.shortcut === 'note') noteBox.focus();
            }, ctx.fail);
            return [noteBox, ctx.button('Save as .pwalab file', () => {
                Lab.download('note.pwalab', noteFile('Note', noteBox.value), NOTE_TYPE);
                ctx.line('Saved to your downloads. The row “Open files” shows how to open it.');
            })];
        }
    });

    // ---- windows with tabs, widgets
    Lab.register({
        id: 'tabbed',
        group: 'launch',
        title: 'App window with tabs',
        what: 'The app gets its own tab strip: PWA Lab stays pinned as the first tab, and “+” opens further ones.',
        where: 'ChromeOS. Elsewhere only with the flag enable-desktop-pwas-tab-strip.',
        docs: 'https://developer.chrome.com/docs/capabilities/tabbed-application-mode',
        support: () => Lab.displayMode() === 'tabbed' ? 'ready'
            : os === 'chromeos' && chromium ? ['install', 'Install the app and open it in a window.'] : 'no',
        init: async ctx => {
            if (Lab.displayMode() === 'tabbed' && !await LabDB.get('proofs', 'tabbed')) await ctx.prove('The window matches “display-mode: tabbed”');
        },
        render: () => h('a', { class: 'btn la-link', href: './tab.html', target: '_blank' }, 'Open the second page')
    });

    let widget = null;

    Lab.register({
        id: 'edge-widgets',
        group: 'launch',
        title: 'Widget in Windows',
        what: 'A card in the Windows Widgets Board with the number of features you have run. The service worker fills it, the app need not be open.',
        where: 'Edge on Windows 11',
        docs: 'https://learn.microsoft.com/en-us/microsoft-edge/progressive-web-apps/how-to/widgets',
        support: () => !widget?.available ? 'no' : widget.installed ? 'ready'
            : needsInstall('press Windows+W, choose “Add widgets” and pick “PWA Lab status”. Edge may ask for Developer Mode in Windows.'),
        // Not awaited: the worker may still be installing, and the page must not wait for it.
        init: ctx => {
            if (!Lab.WEB || !navigator.serviceWorker) return;
            Lab.sw('launch-widget').then(state => { widget = state; return ctx.refresh(); })
                .catch(err => Lab.log('info', `Widgets: ${err.message}`));
        },
        render: ctx => widget?.available ? ctx.button('Update the widget', async () => {
            const sent = await Lab.sw('launch-widget-update');
            if (!sent) return ctx.line('No widget on the board yet', 'warn');
            ctx.line(`Sent count ${sent.count} at ${sent.updated}`, 'success');
        }, 'primary') : []
    });

    Lab.register({
        id: 'inbox',
        group: 'launch',
        title: 'Inbox',
        what: 'Every share, file and link the operating system has delivered, kept in this browser until you delete it.',
        docs: 'https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API',
        support: () => Lab.installed() ? 'ready'
            : chromium ? ['install', 'Only the installed app receives anything.'] : ['no', 'This browser delivers nothing to web apps.'],
        render: ctx => {
            const box = h('div', { class: 'la-list wide' });
            const clear = ctx.button('Delete all', async () => {
                await LabDB.clear('inbox');
                await drawInbox();
            }, 'danger');
            drawInbox = async () => {
                const items = (await LabDB.all('inbox')).reverse();
                clear.hidden = !items.length;
                box.replaceChildren(...items.length
                    ? items.map(entry => itemView(ctx, entry, async () => {
                        await LabDB.delete('inbox', entry.n);
                        await drawInbox();
                    }))
                    : [h('p', {}, 'Empty. Shares, opened files and web+pwalab links end up here.')]);
                const real = items.filter(e => e.via !== 'page');
                if (real.length && Lab.installed() && !await LabDB.get('proofs', 'inbox')) {
                    await ctx.prove(`Read ${real.length} delivered item${real.length === 1 ? '' : 's'} back from the database, newest: ${VIA[real[0].via]}`);
                }
            };
            addEventListener('lab:worker', e => { if (e.detail.entry?.kind === 'share') drawInbox().catch(ctx.fail); });
            drawInbox().catch(ctx.fail);
            return [box, clear];
        }
    });
})();

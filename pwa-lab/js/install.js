// The manifest and the OS decide most of this and a page can't ask either of them, so the rows in
// install.js and launch.js need to know the platform.
const LabOS = (() => {
    const ua = navigator.userAgent;
    // iPadOS says "Macintosh" and gives itself away by its touch screen.
    const os = /CrOS/.test(ua) ? 'chromeos'
        : /Android/.test(ua) ? 'android'
        : /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? 'ios'
        : /Macintosh/.test(ua) ? 'macos'
        : /Windows/.test(ua) ? 'windows' : 'linux';
    const browser = /Edg(A|iOS)?\//.test(ua) ? 'edge'
        : /Firefox|FxiOS/.test(ua) ? 'firefox'
        : /SamsungBrowser/.test(ua) ? 'samsung'
        : /Chrome\/|CriOS/.test(ua) ? 'chrome' : 'safari';
    const chromium = os !== 'ios' && /Chrome\//.test(ua);
    return { os, browser, chromium, desktop: !['android', 'ios'].includes(os) };
})();

(() => {
    const { h } = Lab;
    const { os, browser, chromium, desktop } = LabOS;
    const SATELLITE = '../pwa-lab-satellite/';
    const MODES = ['browser', 'minimal-ui', 'standalone', 'fullscreen', 'window-controls-overlay', 'tabbed', 'picture-in-picture'];

    const canInstall = () => Lab.WEB && (browser !== 'firefox' || ['android', 'windows'].includes(os));

    // Both events can fire before Lab.start() reaches init().
    let prompt = null;
    let installedAt = 0;
    let drawInstall = () => {};
    addEventListener('beforeinstallprompt', event => {
        event.preventDefault();
        prompt = event;
        drawInstall();
        Lab.refresh('install');
    });
    addEventListener('appinstalled', () => {
        installedAt = Date.now();
        prompt = null;
        drawInstall();
        Lab.prove('appinstalled', 'The appinstalled event fired');
    });

    Lab.css(`
        .in-install install { background-color: #f97316; color: #1a0a00; font-size: 16px; border-radius: 10px; padding: 10px 14px; }
        .in-modes { display: grid; grid-template-columns: auto 1fr; gap: 2px 16px; font: .85rem/1.6 var(--mono); }
        .in-modes dt { overflow-wrap: anywhere; }
        .in-modes dd { color: var(--muted); }
        .in-modes .on { color: var(--ok); }
        .in-masks { display: flex; flex-wrap: wrap; gap: 16px; margin: 0; padding: 0; }
        .in-masks figure { text-align: center; font-size: .8rem; color: var(--muted); }
        .in-masks .shape { width: 80px; height: 80px; margin: 0 auto 4px; overflow: hidden; position: relative; }
        .in-masks .shape img { width: 100%; height: 100%; display: block; border-radius: 0; }
        .in-masks .zone::after { content: ''; position: absolute; inset: 10%; border: 1px dashed #fff; border-radius: 50%; }
    `);

    async function proveOnce(ctx, id, evidence) {
        if (!await LabDB.get('proofs', id)) await ctx.prove(evidence);
    }

    function handSteps() {
        if (os === 'ios') return 'Tap Share, then “Add to Home Screen”, and leave “Open as Web App” on.';
        if (browser === 'safari') return 'In the menu bar choose File, then “Add to Dock”.';
        if (browser === 'firefox' && os === 'android') return 'Open the browser menu and choose “Install” or “Add to Home screen”.';
        if (browser === 'firefox' && os === 'windows') return 'Use the taskbar button in the address bar. Firefox pins the page as a taskbar app and does not read the manifest.';
        if (browser === 'firefox') return 'Firefox can’t install web apps on this system. Open this page in Chrome or Edge.';
        if (browser === 'samsung') return 'Open the browser menu, choose “Add page to”, then “Home screen”.';
        if (os === 'android') return 'Open the browser menu, choose “Add to Home screen”, then “Install”.';
        if (browser === 'edge') return 'Click the app icon in the address bar, or open the menu, “Apps”, “Install this site as an app”.';
        return 'Click the install icon in the address bar, or open the menu, “Cast, save, and share”, “Install page as app”.';
    }

    const loadImage = src => new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error(`${src} does not load`));
        img.src = src;
    });

    // ---- manifest

    // `id` resolves against the origin of start_url, not against the manifest like every other URL in there.
    function resolveManifest(m, base) {
        const start = new URL(m.start_url ?? location.href, base);
        const scope = new URL(m.scope ?? new URL('.', start), base);
        const id = new URL(m.id ?? start, start.origin);
        scope.search = scope.hash = id.hash = '';
        return { start, scope, id };
    }

    async function checkManifest(ctx, out) {
        const link = document.querySelector('link[rel=manifest]');
        if (!link) throw new Error('This page links no manifest');
        const res = await fetch(link.href, { cache: 'no-cache' });
        if (!res.ok) throw new Error(`The manifest answers with HTTP ${res.status}`);
        const m = await res.json();
        const { start, scope, id } = resolveManifest(m, link.href);
        const problems = [];
        const expect = (ok, text) => { if (!ok) problems.push(text); };

        expect(m.name || m.short_name, 'neither name nor short_name');
        expect(start.origin === location.origin && start.href.startsWith(scope.href), 'start_url is outside the scope');
        expect(location.href.startsWith(scope.href), 'this page is outside the scope');
        expect(id.href === Lab.SCOPE, `id does not name this address (${Lab.SCOPE})`);
        expect(['standalone', 'fullscreen', 'minimal-ui'].includes(m.display), `display "${m.display}" is not installable`);

        const images = [...m.icons ?? [], ...(m.shortcuts ?? []).flatMap(s => s.icons ?? []), ...m.screenshots ?? []];
        const rows = await Promise.all(images.map(async icon => {
            const src = new URL(icon.src, link.href);
            const name = src.pathname.split('/').pop();
            try {
                const img = await loadImage(src.href);
                const real = `${img.naturalWidth}x${img.naturalHeight}`;
                const ok = icon.sizes === 'any' || icon.sizes === real;
                expect(ok, `${name} says ${icon.sizes} but is ${real}`);
                return { ok, text: `${ok ? '✓' : '✗'} ${name}  ${icon.sizes === 'any' ? 'any size' : real}  ${icon.purpose ?? icon.form_factor ?? ''}` };
            } catch {
                problems.push(`${name} does not load`);
                return { ok: false, text: `✗ ${name}  does not load` };
            }
        }));
        expect((m.icons ?? []).some(i => (i.purpose ?? 'any') === 'any' && (i.sizes === 'any' || parseInt(i.sizes) >= 144)), 'no icon of 144 px or more with purpose "any"');

        out.hidden = false;
        out.textContent = [
            `type       ${res.headers.get('content-type')}`,
            `id         ${id}`,
            `start_url  ${start}`,
            `scope      ${scope}`,
            `display    ${[...m.display_override ?? [], m.display].join(' → ')}`,
            `members    ${Object.keys(m).join(', ')}`,
            '', ...rows.map(r => r.text)
        ].join('\n');

        for (const p of problems) ctx.line(p, 'error');
        if (problems.length) return;
        ctx.line('Everything the manifest promises is there', 'success');
        ctx.prove(`${Object.keys(m).length} members parsed, id ${id.pathname}, ${rows.length} images loaded with their declared size`);
    }

    Lab.register({
        id: 'manifest',
        group: 'install',
        title: 'Web app manifest',
        what: 'A JSON file that tells the browser name, icons, window style and which launches the app accepts. This reads it the way a browser does and loads every image it names.',
        docs: 'https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Manifest',
        support: () => Lab.WEB ? 'ready' : ['no', 'A page opened from disk has no manifest.'],
        render: ctx => {
            const out = h('pre', { hidden: true });
            return [ctx.button('Check the manifest', () => checkManifest(ctx, out), 'primary'), out];
        }
    });

    // ---- installing this app

    // Resolving is not enough as evidence: the install APIs also resolve when they merely open an app that is already there.
    async function afterInstall(ctx, how) {
        const since = Date.now();
        while (Date.now() - since < 4000 && !(installedAt > since - 10000)) await new Promise(r => setTimeout(r, 100));
        if (installedAt > since - 10000) {
            ctx.line('Installed', 'success');
            ctx.prove(`${how}, then appinstalled fired`);
        } else {
            ctx.line(`${how}, but no appinstalled event followed. The app was probably installed already.`, 'warn');
        }
    }

    function installElement(ctx, how, done, manifest) {
        const el = h('install', { lang: 'en', manifest, oninstallresult: e => {
            if (e.result === 'success') done(`${how} reported success`);
            else ctx.line(`${how} reported “${e.result}”`, e.result === 'aborted' ? 'warn' : 'error');
        } });
        el.addEventListener('validationstatuschange', () => {
            if (!el.isValid && el.invalidReason) Lab.log('info', `${how} is blocked for now: ${el.invalidReason}`);
        });
        return el;
    }

    Lab.register({
        id: 'install',
        group: 'install',
        title: 'Install this app',
        what: 'Puts PWA Lab next to your other apps, with its own icon and window. The most direct way this browser offers comes first.',
        where: 'By button in Chrome and Edge, by menu in most other browsers',
        docs: 'https://developer.mozilla.org/en-US/docs/Web/API/Navigator/install',
        support: () => {
            if (!Lab.WEB) return ['no', 'Only pages served over https can be installed.'];
            if (Lab.installed()) return ['ready', 'Done: this window is the installed app.'];
            if ('install' in navigator || prompt) return 'ready';
            if (!canInstall()) return ['no', handSteps()];
            return ['manual', chromium ? 'The browser has not offered an install prompt. Either the app is installed already, or it has to be done in the menu.' : 'This browser has no install button for pages.'];
        },
        init: ctx => Lab.installed() && proveOnce(ctx, 'install', 'This window is the installed app'),
        render: ctx => {
            const box = h('div', { class: 'demo wide in-install' });
            drawInstall = () => {
                const ways = [];
                const kind = () => ways.length ? '' : 'primary';
                if (Lab.WEB && 'HTMLInstallElement' in window) {
                    ways.push(installElement(ctx, 'The <install> element', how => afterInstall(ctx, how)));
                }
                if (Lab.WEB && 'install' in navigator) {
                    ways.push(ctx.button('navigator.install()', async () => {
                        await navigator.install();
                        await afterInstall(ctx, 'navigator.install() resolved');
                    }, kind()));
                }
                if (prompt) {
                    ways.push(ctx.button('Saved install prompt', async () => {
                        const event = prompt;
                        prompt = null;     // prompt() works once per event
                        const { outcome } = await event.prompt();
                        if (outcome === 'accepted') await afterInstall(ctx, 'The beforeinstallprompt dialog was accepted');
                        else ctx.line('Dismissed. The browser offers a new prompt later.', 'warn');
                        drawInstall();
                    }, kind()));
                }
                box.replaceChildren(...ways);
                box.hidden = !ways.length;
            };
            drawInstall();
            return [box, h('p', {}, h('b', {}, 'By hand: '), handSteps())];
        }
    });

    Lab.register({
        id: 'appinstalled',
        group: 'install',
        title: 'Install event',
        what: 'The browser tells the page when an install has finished, no matter how it was started.',
        where: 'Chromium browsers',
        docs: 'https://developer.mozilla.org/en-US/docs/Web/API/Window/appinstalled_event',
        support: () => 'onappinstalled' in window
            ? Lab.installed() ? ['manual', 'It fires in the tab that installs the app. To see it again, uninstall and install once more.'] : 'ready'
            : 'no',
        render: ctx => [
            h('p', {}, 'The page has listened since it loaded. Install the app and this row turns green by itself.'),
            ctx.button('Go to “Install this app”', () => { location.hash = 'install'; })
        ]
    });

    Lab.register({
        id: 'display-mode',
        group: 'install',
        title: 'Installed or not',
        what: 'The page can see which kind of window it runs in, and CSS can react to it.',
        docs: 'https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@media/display-mode',
        support: () => Lab.installed() ? 'ready' : canInstall() ? ['install', 'This is a browser tab. The list changes once you open the installed app.']
            : ['no', 'This browser can’t install apps on this system, so there is only the tab.'],
        init: ctx => Lab.installed() && proveOnce(ctx, 'display-mode', `The app window matches “display-mode: ${Lab.displayMode()}”`),
        render: () => {
            const list = h('dl', { class: 'in-modes wide' });
            const draw = () => {
                const rows = MODES.map(m => [m, matchMedia(`(display-mode: ${m})`).matches]);
                if ('standalone' in navigator) rows.push(['navigator.standalone', navigator.standalone === true]);
                list.replaceChildren(...rows.flatMap(([name, on]) => [
                    h('dt', { class: on && 'on' }, name), h('dd', { class: on && 'on' }, on ? 'yes' : 'no')
                ]));
            };
            for (const m of MODES) matchMedia(`(display-mode: ${m})`).addEventListener('change', draw);
            draw();
            return list;
        }
    });

    Lab.register({
        id: 'related-apps',
        group: 'install',
        title: 'Is it installed already?',
        what: 'Asks from a normal tab whether the app is on this device, so a page can hide its install button.',
        where: 'Chrome and Edge, desktop and Android',
        docs: 'https://developer.chrome.com/docs/capabilities/get-installed-related-apps',
        support: () => 'getInstalledRelatedApps' in navigator ? 'ready' : 'no',
        render: ctx => ctx.button('Ask the browser', async () => {
            const apps = await navigator.getInstalledRelatedApps();
            const own = apps.find(a => a.platform === 'webapp');
            if (own) {
                ctx.line(`Installed: ${own.id ?? own.url}`, 'success');
                return ctx.prove(`getInstalledRelatedApps() returned ${own.id ?? own.url}`);
            }
            ctx.line(location.hostname === 'markus1189.github.io'
                ? 'Not found. Install the app first; a fresh install can take a moment to show up.'
                : 'Not found. The manifest names the published app, so a copy on another address never finds itself.', 'warn');
        }, 'primary')
    });

    // ---- icons

    // Distance of the farthest non-background pixel from the centre, as a share of half the icon's width.
    function measure(img) {
        const size = img.naturalWidth;
        const canvas = h('canvas', { width: size, height: size });
        const g = canvas.getContext('2d', { willReadFrequently: true });
        g.drawImage(img, 0, 0);
        const { data } = g.getImageData(0, 0, size, size);
        let reach = 0, seeThrough = 0, solid = 0;
        for (let i = 0; i < data.length; i += 4) {
            const alpha = data[i + 3];
            if (alpha < 255) seeThrough++;
            if (alpha > 127) solid++;
            const diff = Math.abs(data[i] - data[0]) + Math.abs(data[i + 1] - data[1]) + Math.abs(data[i + 2] - data[2]);
            if (diff < 24) continue;
            const x = (i / 4) % size, y = Math.floor(i / 4 / size);
            reach = Math.max(reach, Math.hypot(x + .5 - size / 2, y + .5 - size / 2) / (size / 2));
        }
        return { reach: Math.ceil(reach * 100), seeThrough, solid: Math.round(solid / size / size * 100) };
    }

    Lab.register({
        id: 'icon-purposes',
        group: 'install',
        title: 'Icons that fit every launcher',
        what: 'Launchers cut icons to their own shape. A maskable icon fills the square and keeps its mark inside the inner 80 %; a monochrome icon is only a stencil that the system colours.',
        where: 'Maskable and monochrome icons are used on Android',
        docs: 'https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Manifest/Reference/icons',
        support: () => Lab.WEB ? 'ready' : ['no', 'Reading image pixels needs a page served over http.'],
        render: ctx => {
            const shape = (label, radius, zone) => h('figure', {},
                h('div', { class: `shape${zone ? ' zone' : ''}`, style: `border-radius:${radius}` },
                    h('img', { src: 'icons/maskable-192.png', alt: '' })),
                h('figcaption', {}, label));
            // As a style attribute, relative to the page. Opened from disk, a mask image is refused with a console error.
            const mask = Lab.WEB ? 'url(icons/monochrome-512.png) center / contain' : 'none';
            const stencil = h('div', { class: 'shape', style: `background:#38bdf8;-webkit-mask:${mask};mask:${mask}` });
            const colour = h('input', { type: 'color', value: '#38bdf8', oninput: () => { stencil.style.backgroundColor = colour.value; } });
            return [
                h('div', { class: 'in-masks wide' },
                    shape('Safe zone', '0', true), shape('Circle', '50%'), shape('Squircle', '36%'),
                    shape('Rounded', '20%'), shape('Teardrop', '50% 50% 10% 50%'),
                    h('figure', {}, stencil, h('figcaption', {}, 'Monochrome'))),
                h('label', {}, 'System colour', colour),
                ctx.button('Measure the icons', async () => {
                    const mask = measure(await loadImage('icons/maskable-512.png'));
                    const mono = measure(await loadImage('icons/monochrome-512.png'));
                    if (mask.reach > 80) throw new Error(`The mark reaches ${mask.reach} % of the way to the edge, only 80 % is safe`);
                    if (mask.seeThrough) throw new Error(`The maskable icon has ${mask.seeThrough} transparent pixels`);
                    if (!mono.seeThrough) throw new Error('The monochrome icon has no transparent area');
                    ctx.prove(`Maskable: opaque, mark reaches ${mask.reach} % (80 % is safe). Monochrome: stencil covers ${mono.solid} % of the square`);
                }, 'primary')
            ];
        }
    });

    // ---- a second app, and login

    Lab.register({
        id: 'install-other',
        group: 'install',
        title: 'Install another app',
        what: 'A page can offer other web apps, like a small store. This one offers the Lab Satellite, a second app with different settings.',
        where: 'Chrome and Edge 158 or later on desktop',
        docs: 'https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/install',
        support: () => Lab.WEB && ('install' in navigator || 'HTMLInstallElement' in window) ? 'ready' : 'no',
        render: ctx => {
            const manifest = `${SATELLITE}manifest.webmanifest`;
            const done = how => {
                ctx.line(how, 'success');
                ctx.confirm('Did the Lab Satellite open, or is it now among your apps?', how);
            };
            return [
                h('div', { class: 'demo wide in-install' },
                    'HTMLInstallElement' in window && Lab.WEB && installElement(ctx, 'The <install manifest> element', done, manifest),
                    'install' in navigator && Lab.WEB && ctx.button('navigator.install({ manifest })', async () => {
                        await navigator.install({ manifest, manifestId: '/tools/pwa-lab-satellite/' });
                        done('navigator.install({ manifest }) resolved');
                    })),
                h('p', {}, 'Without either, open the ', h('a', { href: SATELLITE, target: '_blank', rel: 'noopener' }, 'Lab Satellite'), ' and install it from there.')
            ];
        }
    });

    Lab.register({
        id: 'run-on-login',
        group: 'install',
        title: 'Start at login',
        what: 'An installed app can open when you log in to the computer. There is no API for it: you switch it on, the page can neither ask nor check.',
        where: 'Chrome and Edge on Windows, macOS and Linux',
        docs: 'https://developer.chrome.com/blog/run-on-login',
        support: () => !chromium || !desktop || os === 'chromeos' ? 'no'
            : Lab.installed() ? ['manual', 'Only you can switch this on.'] : ['install', 'Install the app, then switch it on.'],
        render: ctx => [
            h('p', {}, browser === 'edge'
                ? 'Open edge://apps, choose “Details” for PWA Lab and turn on “Auto-start on device login”. Then log out and in again.'
                : 'Open chrome://apps, right-click PWA Lab and tick “Start app when you sign in”. Then log out and in again.'),
            ctx.button('I have logged in again', () => ctx.confirm('Did PWA Lab open by itself?', 'Opened at login'))
        ]
    });
})();

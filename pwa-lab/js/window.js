// Group "window": what an installed app may do with its own window. Contract: docs/pwa-lab.md.
(() => {
    const { h } = Lab;
    const MDN = 'https://developer.mozilla.org/en-US/docs/Web/';
    const HANDHELD = !LabOS.desktop;
    const LINUX = LabOS.os === 'linux';
    const APPLE = ['macos', 'ios'].includes(LabOS.os);
    const media = query => matchMedia(query).matches;
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

    async function until(test, ms = 2000) {
        const end = performance.now() + ms;
        while (!test()) {
            if (performance.now() > end) return false;
            await pause(50);
        }
        return true;
    }

    Lab.css(`
        .w-bar { flex-basis: 100%; height: 34px; border: 1px solid var(--border); border-radius: 8px 8px 0 0; background: var(--raised); position: relative; overflow: hidden; }
        .w-bar i { position: absolute; background: #9a4a0f; }
        .w-bar span { position: absolute; inset: 0; display: grid; place-items: center; font: .8rem var(--mono); }
        .w-screens { position: relative; }
        .w-screens button { position: absolute; border: 2px solid var(--bg); border-radius: 8px; background: var(--raised); color: var(--text); font: .8rem/1.4 var(--mono); cursor: pointer; padding: 4px; overflow: hidden; }
        .w-screens button:hover, .w-screens .current { background: #3a2412; }
        .w-stage:not(:fullscreen) { display: none; }
        .w-stage { background: var(--bg); color: var(--text); display: grid; place-content: center; justify-items: center; gap: 20px; text-align: center; padding: 24px; }
        .w-stage kbd { font: 600 clamp(2rem, 10vw, 5rem)/1 var(--mono); color: var(--accent); }
        .w-tiles { flex-basis: 100%; display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; max-width: 320px; }
        .w-tiles b { background: var(--raised); border: 1px solid var(--border); border-radius: 8px; aspect-ratio: 1; display: grid; place-items: center; font-family: var(--mono); }
        .w-tiles b:first-child { grid-area: span 2 / span 2; background: var(--accent); color: #1a0a00; font-size: 1.6rem; }
        #f-cross-document-transition .name { view-transition-name: pwa-lab-title; flex: 0 1 auto; margin-right: auto; }
        @media (prefers-reduced-motion: reduce) {
            ::view-transition-group(*), ::view-transition-old(*), ::view-transition-new(*) { animation: none !important; }
        }
    `);

    const POPUP_CSS = `:root { color-scheme: dark; } * { box-sizing: border-box; margin: 0; }
        body { background: #0a0a0a; color: #e5e5e5; font: 16px/1.5 system-ui, sans-serif; padding: 16px; display: grid; gap: 10px; align-content: center; justify-items: center; text-align: center; min-height: 100vh; }
        strong { font: 600 3rem/1 ui-monospace, Menlo, Consolas, monospace; color: #f97316; }
        time { font: 1.1rem ui-monospace, Menlo, Consolas, monospace; }
        button { background: #1e1e1e; color: inherit; border: 1px solid #2a2a2a; border-radius: 10px; font: inherit; min-height: 44px; padding: 8px 14px; cursor: pointer; }`;

    function furnish(win, title, ...content) {
        win.document.title = title;
        win.document.documentElement.lang = 'en';
        win.document.head.append(h('style', {}, POPUP_CSS));
        win.document.body.append(...content);
        return win;
    }

    function popup(left, top, width, height, title, text) {
        const win = open('', '', `popup,left=${Math.round(left)},top=${Math.round(top)},width=${width},height=${height}`);
        if (!win) throw new Error('The browser blocked the popup. Allow popups for this site and try again.');
        return furnish(win, title, h('p', {}, text), h('button', { type: 'button', onclick: () => win.close() }, 'Close'));
    }

    // ---- badge
    Lab.register({
        id: 'badge',
        group: 'window',
        title: 'App badge',
        what: 'Puts a number or a dot on the app icon, like a mail app does for unread messages.',
        where: 'Installed app on Windows, macOS, ChromeOS and iOS.',
        docs: `${MDN}API/Badging_API`,
        support: () => {
            if (!('setAppBadge' in navigator)) return 'no';
            if (LINUX) return ['no', 'Browsers on Linux accept the call and draw nothing.'];
            if (!Lab.installed()) return ['install', 'Without an app icon there is nothing to put a badge on.'];
            if (!APPLE || !('Notification' in globalThis) || Notification.permission === 'granted') return 'ready';
            const why = 'Apple devices draw the badge only if this site may show notifications.';
            return Notification.permission === 'denied' ? ['blocked', why] : ['ready', why];
        },
        render: ctx => {
            if (!('setAppBadge' in navigator)) return [];
            const set = (label, args, question, evidence, kind) => ctx.button(label, async () => {
                await navigator.setAppBadge(...args());
                ctx.line('The browser accepted the badge. It does not say whether the icon shows one.');
                ctx.confirm(question, evidence);
            }, kind);
            return [
                set('Set to 7', () => [7], 'Is there a 7 on the app icon?', 'Badge 7 on the app icon', 'primary'),
                set('Show my count', () => [Number(document.getElementById('count').textContent)],
                    'Does the icon show the number of exercised features?', 'Exercise count on the app icon'),
                set('Dot, no number', () => [], 'Is there a badge without a number?', 'Dot on the app icon'),
                ctx.button('Clear', async () => {
                    await navigator.clearAppBadge();
                    ctx.line('Cleared');
                }),
                APPLE && 'Notification' in globalThis && Notification.permission === 'default'
                    && ctx.button('Allow notifications', async button => {
                        ctx.line(`Notifications for all of ${location.host}: ${await Notification.requestPermission()}`);
                        button.remove();
                        ctx.refresh();
                    })
            ].filter(Boolean);
        },
        reset: () => navigator.clearAppBadge?.().catch(() => {})
    });

    // ---- window controls overlay
    const wco = navigator.windowControlsOverlay;
    const wcoEvidence = () => {
        const r = wco.getTitlebarAreaRect();
        return wco.visible && r.width
            ? `Title bar area ${Math.round(r.width)} × ${Math.round(r.height)} px at ${Math.round(r.x)}, ${Math.round(r.y)}` : null;
    };

    Lab.register({
        id: 'window-controls-overlay',
        group: 'window',
        title: 'Title bar overlay',
        what: 'The app draws into the title bar and only the window buttons stay the system’s. PWA Lab moves its back link up there.',
        where: 'Installed app in Chrome and Edge on desktop.',
        docs: `${MDN}API/Window_Controls_Overlay_API`,
        support: () => {
            if (!wco || HANDHELD) return 'no';
            if (!Lab.installed()) return ['install', 'A browser tab has no title bar of its own.'];
            if (Lab.displayMode() === 'tabbed') return ['no', 'This install uses tabbed mode, which takes the place of the overlay.'];
            return wco.visible ? 'ready'
                : ['manual', 'Click the small arrow in the title bar to hand the title bar to the app.'];
        },
        init: ctx => {
            let timer;
            wco?.addEventListener('geometrychange', () => {
                clearTimeout(timer);
                timer = setTimeout(ctx.refresh, 400);
            });
        },
        render: ctx => {
            if (!wco) return [];
            const area = h('i');
            const label = h('span');
            const draw = () => {
                const r = wco.getTitlebarAreaRect();
                Object.assign(area.style, { left: `${100 * r.x / innerWidth}%`, width: `${100 * r.width / innerWidth}%`, top: 0, bottom: 0 });
                label.textContent = wco.visible ? `${Math.round(r.width)} of ${innerWidth} px` : 'overlay off';
            };
            wco.addEventListener('geometrychange', draw);
            draw();
            return [
                h('div', { class: 'w-bar', title: 'Orange: the part of the title bar the app may use' }, area, label),
                ctx.button('Measure the title bar', () => wcoEvidence() ? ctx.prove(wcoEvidence())
                    : ctx.line('The overlay is off, the title bar still belongs to the system.', 'warn'), 'primary')
            ];
        }
    });

    // ---- document picture-in-picture
    Lab.register({
        id: 'document-pip',
        group: 'window',
        title: 'Floating window',
        what: 'A small window that stays above all others and holds any HTML, not just video. This one shows your exercise count and a stopwatch while you work elsewhere.',
        where: 'Chrome, Edge and Firefox on desktop; no installation needed.',
        docs: `${MDN}API/Document_Picture-in-Picture_API`,
        support: () => 'documentPictureInPicture' in window ? 'ready' : 'no',
        render: ctx => {
            if (!('documentPictureInPicture' in window)) return [];
            const label = 'Open the floating window';
            return ctx.button(label, async button => {
                if (documentPictureInPicture.window) return documentPictureInPicture.window.close();
                const win = await documentPictureInPicture.requestWindow({ width: 300, height: 220 });
                const count = h('strong');
                const rest = h('p');
                const clock = h('time');
                let since = Date.now();
                const tick = () => {
                    const s = Math.floor((Date.now() - since) / 1000);
                    clock.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
                };
                const mirror = () => {
                    count.textContent = document.getElementById('count').textContent;
                    rest.textContent = document.getElementById('total').textContent;
                };
                furnish(win, 'PWA Lab', count, rest, clock,
                    h('button', { type: 'button', onclick: () => { since = Date.now(); tick(); } }, 'Restart stopwatch'));
                tick();
                mirror();
                const observer = new MutationObserver(mirror);
                observer.observe(document.querySelector('.score'), { childList: true, subtree: true, characterData: true });
                win.setInterval(tick, 1000);
                win.addEventListener('pagehide', () => {
                    observer.disconnect();
                    button.textContent = label;
                });
                button.textContent = 'Close the floating window';
                await pause(300);
                if (win.matchMedia('(display-mode: picture-in-picture)').matches) {
                    ctx.prove(`Floating window of ${win.innerWidth} × ${win.innerHeight} px in display mode picture-in-picture`);
                } else ctx.confirm('Is there a small window above the others?', `Floating window of ${win.innerWidth} × ${win.innerHeight} px`);
            }, 'primary');
        }
    });

    // ---- window management
    Lab.register({
        id: 'window-management',
        group: 'window',
        title: 'Several screens',
        what: 'Lists the connected screens and opens a window on the one you choose, as a presentation app would for its speaker view.',
        where: 'Chrome and Edge on desktop; asks for permission.',
        docs: `${MDN}API/Window_Management_API`,
        support: async () => {
            if (!('getScreenDetails' in window) || HANDHELD) return 'no';
            const permission = await navigator.permissions.query({ name: 'window-management' }).catch(() => null);
            if (permission?.state === 'denied') return ['blocked', 'Window management is denied for this site. The site settings can undo that.'];
            return screen.isExtended ? 'ready' : ['ready', 'Only one screen is connected; the demo works, but there is nothing to choose.'];
        },
        render: ctx => {
            if (!('getScreenDetails' in window)) return [];
            const map = h('div', { class: 'w-screens', hidden: true });
            let details = null;

            const place = async (target, number) => {
                const [width, height] = [380, 240];
                const win = popup(target.availLeft + (target.availWidth - width) / 2, target.availTop + (target.availHeight - height) / 2,
                    width, height, 'PWA Lab popup', `Opened on screen ${number}`);
                const inside = () => win.screenX >= target.left && win.screenX < target.left + target.width
                    && win.screenY >= target.top && win.screenY < target.top + target.height;
                await pause(400);
                if (await until(inside)) ctx.prove(`Popup at ${win.screenX}, ${win.screenY} on screen ${number} of ${details.screens.length}`);
                else ctx.line(`The popup reports ${win.screenX}, ${win.screenY}, which is not on screen ${number}. Some window managers place windows themselves.`, 'warn');
            };

            const draw = () => {
                const { screens, currentScreen } = details;
                const left = Math.min(...screens.map(s => s.left));
                const top = Math.min(...screens.map(s => s.top));
                const width = Math.max(...screens.map(s => s.left + s.width)) - left;
                const height = Math.max(...screens.map(s => s.top + s.height)) - top;
                Object.assign(map.style, { aspectRatio: `${width} / ${height}`, width: `min(100%, ${Math.round(200 * width / height)}px)` });
                map.hidden = false;
                map.replaceChildren(...screens.map((s, i) => h('button', {
                    type: 'button',
                    class: s === currentScreen ? 'current' : '',
                    style: `left:${100 * (s.left - left) / width}%;top:${100 * (s.top - top) / height}%;width:${100 * s.width / width}%;height:${100 * s.height / height}%`,
                    onclick: () => place(s, i + 1).catch(ctx.fail)
                }, `${i + 1}: ${s.width} × ${s.height}${s.isPrimary ? ', main' : ''}`)));
            };

            return [
                ctx.button('Find my screens', async () => {
                    try { details ??= await getScreenDetails(); } finally { ctx.refresh(); }
                    details.onscreenschange = details.oncurrentscreenchange = draw;
                    draw();
                    ctx.line(`${details.screens.length} ${details.screens.length === 1 ? 'screen' : 'screens'} found. Click one to open a popup there.`);
                }, 'primary'),
                map
            ];
        }
    });

    // ---- additional windowing controls
    Lab.register({
        id: 'windowing-controls',
        group: 'window',
        title: 'Own window buttons',
        what: 'The app maximizes, minimizes and restores its window by itself and can forbid resizing. It needs the same permission as “Several screens”.',
        where: 'Installed app on ChromeOS; elsewhere behind chrome://flags/#enable-desktop-pwas-additional-windowing-controls.',
        docs: 'https://www.w3.org/TR/window-management/',
        support: () => !('maximize' in window) ? 'no' : Lab.installed() ? 'ready' : ['install', 'A page in a tab may not control the browser window.'],
        render: ctx => {
            if (!('maximize' in window)) return [];
            const act = (label, call, query, kind) => ctx.button(label, async () => {
                if (media(query)) return ctx.line(`${query} matches already, so there is nothing to change.`, 'warn');
                await getScreenDetails();
                await call();
                if (await until(() => media(query))) ctx.prove(`${label}: ${query} matches, window ${outerWidth} × ${outerHeight} px`);
                else ctx.line(`${query} does not match, so the window did not follow.`, 'warn');
            }, kind);
            return [
                act('Maximize', () => window.maximize(), '(display-state: maximized)', 'primary'),
                act('Restore', () => window.restore(), '(display-state: normal)'),
                act('Minimize', () => window.minimize(), '(display-state: minimized)'),
                act('Forbid resizing', () => window.setResizable(false), '(resizable: false)'),
                act('Allow resizing', () => window.setResizable(true), '(resizable: true)')
            ];
        }
    });

    // ---- move and resize
    Lab.register({
        id: 'move-resize',
        group: 'window',
        title: 'Move and resize a window',
        what: 'A page may move and resize a popup it opened, and an installed app its own window.',
        where: 'Desktop browsers.',
        docs: `${MDN}API/Window/moveTo`,
        support: () => HANDHELD ? ['no', 'Phones and tablets place windows themselves.']
            : LINUX ? ['ready', 'Moving works under X11. Under Wayland a window can’t choose its position.'] : 'ready',
        render: ctx => {
            let win = null;
            const box = w => [w.screenX, w.screenY, w.outerWidth, w.outerHeight];
            const change = async (target, name, call, from, to) => {
                const measure = () => box(target).slice(from, to).join(' × ');
                const before = measure();
                call(target);
                if (await until(() => measure() !== before)) {
                    await pause(300);
                    ctx.prove(`${name} from ${before} to ${measure()} px`);
                } else ctx.line(`Still at ${before} px. The window system ignored the request.`, 'warn');
            };
            const withPopup = (label, name, call, from, to) => ctx.button(label, async () => {
                if (!win || win.closed) return ctx.line('Open the popup first.', 'warn');
                await change(win, name, call, from, to);
            });
            return [
                ctx.button('Open a popup', () => {
                    if (win && !win.closed) return win.focus();
                    win = popup(screenX + 60, screenY + 90, 360, 260, 'PWA Lab popup', 'PWA Lab controls this window.');
                }, 'primary'),
                withPopup('Move it', 'Popup moved', w => w.moveBy(80, 60), 0, 2),
                withPopup('Resize it', 'Popup resized', w => w.resizeBy(90, 70), 2, 4),
                Lab.installed() && !HANDHELD && ctx.button('Resize the app', async () => {
                    const grow = outerWidth < 900 ? 120 : -120;
                    await change(window, 'App window resized', w => w.resizeBy(grow, 0), 2, 4);
                })
            ].filter(Boolean);
        }
    });

    // ---- fullscreen
    Lab.register({
        id: 'fullscreen',
        group: 'window',
        title: 'Fullscreen',
        what: 'Hides the browser and system bars until you leave with Esc, the back gesture or the button.',
        where: 'All browsers except on iPhone.',
        docs: `${MDN}API/Fullscreen_API`,
        support: () => !('requestFullscreen' in Element.prototype) ? 'no'
            : document.fullscreenEnabled ? 'ready' : ['blocked', 'This browser or the page around it does not allow fullscreen.'],
        render: ctx => {
            if (!('requestFullscreen' in Element.prototype)) return [];
            const page = document.documentElement;
            const button = ctx.button('Go fullscreen', async () => {
                if (document.fullscreenElement) return document.exitFullscreen();
                const before = `${innerWidth} × ${innerHeight}`;
                await page.requestFullscreen({ navigationUI: 'hide' });
                await pause(600);
                if (document.fullscreenElement === page) ctx.prove(`Fullscreen with ${innerWidth} × ${innerHeight} px, before ${before} px`);
            }, 'primary');
            document.addEventListener('fullscreenchange', () => {
                button.textContent = document.fullscreenElement === page ? 'Leave fullscreen' : 'Go fullscreen';
            });
            return button;
        }
    });

    // ---- orientation lock
    let locked = false;
    let releaseOrientation = null;

    Lab.register({
        id: 'orientation-lock',
        group: 'window',
        title: 'Orientation lock',
        what: 'Turns the app to landscape or portrait and keeps it there, however you hold the device. In a browser tab it needs fullscreen first, which the button takes care of.',
        where: 'Android: Chrome, Edge, Firefox.',
        docs: `${MDN}API/ScreenOrientation/lock`,
        support: () => !('lock' in (screen.orientation ?? {})) ? 'no'
            : HANDHELD ? 'ready' : ['no', 'Desktop browsers have the method, but a monitor does not turn.'],
        stop: () => locked && releaseOrientation(),
        render: ctx => {
            if (!('lock' in (screen.orientation ?? {}))) return [];
            releaseOrientation = async () => {
                locked = false;
                screen.orientation.unlock();
                if (document.fullscreenElement) await document.exitFullscreen();
            };
            return [
                ctx.button('Turn to the other orientation', async () => {
                    const before = screen.orientation.type;
                    const target = before.startsWith('portrait') ? 'landscape' : 'portrait';
                    if (!Lab.installed() && !document.fullscreenElement) await document.documentElement.requestFullscreen();
                    try {
                        await screen.orientation.lock(target);
                        locked = true;
                    } catch (err) {
                        await releaseOrientation();
                        throw err;
                    }
                    if (await until(() => screen.orientation.type.startsWith(target))) {
                        ctx.prove(`Locked to ${target}: ${before} became ${screen.orientation.type}, ${innerWidth} × ${innerHeight} px`);
                    } else ctx.line(`Accepted, but the screen stays ${screen.orientation.type}.`, 'warn');
                }, 'primary'),
                ctx.button('Release the lock', async () => {
                    await releaseOrientation();
                    ctx.line('Released');
                })
            ];
        }
    });

    // ---- keyboard lock
    let optionRead = null;

    // The option has no feature test. A browser that knows it reads the getter, also when it refuses the request.
    function knowsLockOption() {
        if (optionRead === null) {
            optionRead = false;
            const options = { get keyboardLock() { optionRead = true; return undefined; } };
            document.createElement('div').requestFullscreen?.(options)?.catch(() => {});
        }
        return optionRead;
    }

    const hasLockMethod = () => 'lock' in (navigator.keyboard ?? {});

    Lab.register({
        id: 'keyboard-lock',
        group: 'window',
        title: 'Keyboard lock',
        what: 'In fullscreen the page also gets keys the browser normally keeps, first of all Esc. Hold Esc to leave.',
        where: 'keyboard.lock(): Chrome and Edge on desktop. The keyboardLock option of requestFullscreen(): Firefox, Safari on macOS.',
        docs: `${MDN}API/Keyboard/lock`,
        support: () => !HANDHELD && (hasLockMethod() || knowsLockOption()) ? 'ready' : 'no',
        render: ctx => {
            if (HANDHELD || !(hasLockMethod() || knowsLockOption())) return [];
            const key = h('kbd', {}, 'Esc');
            const hint = h('p');
            const stage = h('div', { class: 'w-stage' }, key, hint,
                h('button', { type: 'button', class: 'btn', onclick: () => document.exitFullscreen() }, 'Leave'));
            let variant = '';
            const onKey = async e => {
                e.preventDefault();
                key.textContent = e.code;
                if (e.code !== 'Escape' || e.repeat) return;
                await pause(400);
                if (document.fullscreenElement !== stage) return;
                hint.textContent = 'Esc reached the page and fullscreen stayed. Hold Esc to leave.';
                ctx.prove(`Esc reached the page while it stayed fullscreen, through ${variant}`);
            };
            const enter = async (name, options, lock) => {
                variant = name;
                key.textContent = 'Esc';
                hint.textContent = 'Press Esc once, then try Ctrl+W, Tab or the arrow keys.';
                addEventListener('keydown', onKey);
                try {
                    await stage.requestFullscreen(options);
                    await lock?.();
                } catch (err) {
                    removeEventListener('keydown', onKey);
                    if (document.fullscreenElement) await document.exitFullscreen();
                    throw err;
                }
            };
            stage.addEventListener('fullscreenchange', () => {
                if (document.fullscreenElement === stage) return;
                removeEventListener('keydown', onKey);
                navigator.keyboard?.unlock?.();
            });
            return [
                hasLockMethod() && ctx.button('Lock with keyboard.lock()',
                    () => enter('keyboard.lock()', { navigationUI: 'hide' }, () => navigator.keyboard.lock()), 'primary'),
                knowsLockOption() && ctx.button('Lock with requestFullscreen()',
                    () => enter('requestFullscreen({ keyboardLock })', { navigationUI: 'hide', keyboardLock: 'browser' }), 'primary'),
                stage
            ].filter(Boolean);
        }
    });

    // ---- view transitions
    const running = () => document.getAnimations().filter(a => a.effect?.pseudoElement?.startsWith('::view-transition')).length;

    Lab.register({
        id: 'view-transition',
        group: 'window',
        title: 'View transition in one page',
        what: 'The browser takes a picture before and after a change and animates between the two, so moving elements need no animation code.',
        where: 'All current browsers.',
        docs: `${MDN}API/View_Transition_API`,
        support: () => 'startViewTransition' in document ? 'ready' : 'no',
        render: ctx => {
            if (!('startViewTransition' in document)) return [];
            const tiles = h('div', { class: 'w-tiles', 'aria-hidden': 'true' },
                ...[1, 2, 3, 4, 5].map(n => h('b', { style: `view-transition-name: pwa-lab-tile-${n}` }, `${n}`)));
            return [
                tiles,
                ctx.button('Next tile to the front', async () => {
                    const start = performance.now();
                    const transition = document.startViewTransition(() => tiles.append(tiles.firstChild));
                    await transition.ready;
                    const count = running();
                    await transition.finished;
                    if (count) ctx.prove(`${count} animations ran in ${Math.round(performance.now() - start)} ms`);
                    else ctx.line('The tiles changed places without an animation, because this device asks for reduced motion.', 'warn');
                }, 'primary')
            ];
        }
    });

    // The page is revealed before Lab.start() calls init, often even before this file runs. In that case only
    // activeViewTransition still knows about the transition.
    let report = null;
    let arrival = null;
    // A skipped transition rejects all three promises, also when the other page is the one that did not take part.
    const quiet = transition => {
        for (const name of ['ready', 'finished', 'updateCallbackDone']) transition?.[name].catch(() => {});
    };
    const arrive = transition => {
        quiet(transition);
        transition?.ready.then(() => {
            const count = running();
            // Every navigation of the lab to itself has a transition too, the reload after a reset for example.
            if (!count || !globalThis.navigation?.activation?.from?.url?.endsWith('/transition.html')) return;
            arrival = `Came back from the second page with ${count} animations running`;
            report?.();
        }, () => {});
    };
    addEventListener('pagereveal', e => arrive(e.viewTransition));
    addEventListener('pageswap', e => quiet(e.viewTransition));
    arrive(document.activeViewTransition);

    Lab.register({
        id: 'cross-document-transition',
        group: 'window',
        title: 'View transition between pages',
        what: 'Two separate HTML pages, joined by an animation. Both opt in with one CSS rule, no script needed. Watch this row’s title become the headline of the other page.',
        where: 'All current browsers.',
        docs: `${MDN}API/View_Transition_API/Using#basic_mpa_view_transition`,
        support: () => !('CSSViewTransitionRule' in window && 'onpagereveal' in window) ? 'no'
            : Lab.WEB ? 'ready' : ['no', 'Files opened from disk do not count as the same site.'],
        init: ctx => {
            report = () => {
                if (arrival) ctx.prove(arrival);
                arrival = null;
            };
            report();
        },
        render: () => h('a', { href: 'transition.html', class: 'btn primary', style: 'text-decoration: none' }, 'Open the other page')
    });

    // ---- theme colour
    Lab.register({
        id: 'theme-colour',
        group: 'window',
        title: 'Changing the title bar colour',
        what: 'The page changes its theme-color while running, and the title bar or status bar follows.',
        where: 'Installed app; on Android also a browser tab.',
        docs: `${MDN}HTML/Reference/Elements/meta/name/theme-color`,
        support: () => {
            if (LabOS.browser === 'firefox' && LabOS.os !== 'ios') return ['no', 'Firefox ignores theme-color.'];
            return Lab.installed() || LabOS.os === 'android' ? 'ready' : ['install', 'In a tab the browser keeps its own colours.'];
        },
        render: ctx => {
            const meta = document.querySelector('meta[name=theme-color]');
            const original = meta.content;
            const apply = colour => {
                const before = meta.content;
                if (colour === before) return ctx.line(`${colour} is set already. Choose another colour.`, 'warn');
                meta.content = picker.value = colour;
                ctx.confirm(`Did the title bar or status bar just turn ${colour}?`, `Bar turned from ${before} to ${colour} with theme-color`);
            };
            const picker = h('input', { type: 'color', value: original, 'aria-label': 'Own colour', onchange: () => apply(picker.value) });
            return [
                ctx.button('Orange', () => apply('#f97316'), 'primary'),
                ctx.button('Blue', () => apply('#2563eb')),
                h('label', {}, picker, 'Own colour'),
                ctx.button('Back to normal', () => {
                    meta.content = picker.value = original;
                    ctx.line(`Back to ${original}`);
                })
            ];
        }
    });
})();

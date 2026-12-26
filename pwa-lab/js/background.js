// Groups "background" and "notify". The worker's half, and nearly all proofs, are in sw-background.js.
(() => {
    const { h } = Lab;
    const MDN = 'https://developer.mozilla.org/en-US/docs/Web/API/';
    const OUTBOX = 'pwa-lab-outbox';
    const REFRESH = 'pwa-lab-refresh';
    const DOWNLOAD = 'pwa-lab-dl-';
    const PERIOD = 12 * 60 * 60 * 1000;
    const SITE_WIDE = `The answer counts for every tool on ${location.host}, not only for PWA Lab.`;
    const ICONS = [{ src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' }];

    const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
    const megabytes = n => `${(n / 1e6).toFixed(1)} MB`;
    const time = t => new Date(t).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'medium' });
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

    const onRegistration = name => Lab.WEB && name in (globalThis.ServiceWorkerRegistration?.prototype ?? {});
    const canNotify = Lab.WEB && 'Notification' in globalThis && onRegistration('showNotification');
    const canPush = canNotify && 'PushManager' in globalThis;
    const inPrototype = name => canNotify && name in Notification.prototype;
    // Only WebKit on iPhone and iPad has navigator.standalone.
    const iosTab = 'standalone' in navigator && !navigator.standalone;

    const NEEDS_WEB = ['no', 'Needs https:// or localhost.'];
    const register = feature => Lab.register({ ...feature, support: Lab.WEB ? feature.support : () => NEEDS_WEB });

    // Reset hooks use the registration last seen here: asking again would wait for a worker that is still installing.
    let reg = null;
    const registration = async () => reg = await Lab.activeRegistration();

    async function permission(name) {
        // Firefox and Safari throw for names they do not know.
        try { return (await navigator.permissions.query({ name })).state; } catch { return 'unknown'; }
    }

    async function onPermissionChange(name, fn) {
        try { (await navigator.permissions.query({ name })).addEventListener('change', fn); } catch { /* unknown name */ }
    }

    const onWorker = fn => addEventListener('lab:worker', ({ detail }) => fn(detail));
    const workerDid = (feature, fn) => onWorker(d => {
        if (d.entry?.feature === feature || d.proof?.id === feature) fn();
    });

    // Undoing what is not there any more must not stop Lab.reset().
    const quietly = async fn => { try { await fn(); } catch { /* already gone */ } };

    function openRow(id) {
        if (location.hash === `#${id}`) dispatchEvent(new HashChangeEvent('hashchange'));
        else location.hash = id;
    }

    Lab.css('.bg-options { display: flex; flex-wrap: wrap; gap: 4px 18px; } .bg-options label { min-height: 32px; }');

    // ================================================================ background

    // ---- background sync
    const canSync = onRegistration('sync');

    async function flushFromPage() {
        if (!(await LabDB.all('outbox')).length) return;
        const { sent } = await Lab.sw('background-outbox');
        if (sent) Lab.log('info', `background-sync: the page sent ${plural(sent, 'entry', 'entries')}, without Background Sync`);
        dispatchEvent(new CustomEvent('lab:outbox'));
    }

    register({
        id: 'background-sync',
        group: 'background',
        title: 'Background Sync',
        what: 'You press Send while offline. The browser wakes the worker once the network is back, even if this page is closed by then.',
        where: 'Chrome, Edge and other Chromium browsers.',
        docs: `${MDN}Background_Synchronization_API`,
        support: async () => {
            if (!canSync) return ['no', 'The outbox below still works here, but only while the page is open.'];
            return await permission('background-sync') === 'denied'
                ? ['blocked', 'Background sync is switched off for this site in the browser settings.'] : 'ready';
        },
        init: () => {
            if (!Lab.WEB || canSync) return;
            addEventListener('online', () => quietly(flushFromPage));
            quietly(flushFromPage);
        },
        render: ctx => {
            const input = h('input', { type: 'text', value: 'Hello from the outbox', 'aria-label': 'Message for the outbox' });
            const list = h('p');
            const update = async () => {
                const items = await LabDB.all('outbox');
                const tags = canSync ? await (await registration()).sync.getTags() : [];
                list.textContent = items.length
                    ? `Waiting: ${items.map(i => `"${i.text}"`).join(', ')}${tags.includes(OUTBOX) ? '. The browser will wake the worker when it is online.' : ''}`
                    : 'The outbox is empty.';
            };
            const safeUpdate = () => quietly(update);
            workerDid('background-sync', safeUpdate);
            addEventListener('lab:outbox', safeUpdate);
            safeUpdate();
            return [
                h('p', {}, 'Go offline first (flight mode, or the network tab of the developer tools), press Send, close this tab, go online again. '
                    + 'There is no server to receive the message: sending is one request to this site, then the entry is deleted.'),
                input,
                ctx.button('Send', async () => {
                    await LabDB.put('outbox', { t: Date.now(), text: input.value });
                    if (canSync) {
                        await (await registration()).sync.register(OUTBOX);
                        ctx.line(navigator.onLine ? 'Queued. You are online, so the browser wakes the worker right away.' : 'Queued. Now go online again, with or without this page.');
                    } else if (navigator.onLine) {
                        await flushFromPage();
                        ctx.line('Sent by the page. This browser has no Background Sync, so this does not count.', 'warn');
                    } else {
                        ctx.line('Queued. The page sends it when it is open and online.');
                    }
                    await update();
                }, 'primary'),
                list
            ];
        }
    });

    // ---- periodic background sync
    const canPeriodic = onRegistration('periodicSync');

    register({
        id: 'periodic-sync',
        group: 'background',
        title: 'Periodic Background Sync',
        what: 'The browser wakes the worker from time to time, so that the app has fresh content before you open it.',
        where: 'Installed app in Chromium browsers.',
        docs: `${MDN}Web_Periodic_Background_Synchronization_API`,
        support: async () => {
            if (!canPeriodic) return 'no';
            if (await permission('periodic-background-sync') === 'granted') return 'ready';
            return Lab.installed()
                ? ['blocked', 'The browser refuses, although the app is installed. It never asks; look for "background sync" in the site settings.']
                : ['install', 'The browser grants this without a question, and only to installed apps.'];
        },
        init: () => onPermissionChange('periodic-background-sync', () => Lab.refresh('periodic-sync')),
        render: ctx => {
            if (!canPeriodic) return [];
            const status = h('p');
            const update = () => quietly(async () => {
                const tags = await (await registration()).periodicSync.getTags();
                status.textContent = tags.length ? `Registered: ${tags.join(', ')}` : 'Nothing is registered.';
            });
            workerDid('periodic-sync', update);
            update();
            return [
                h('p', {}, 'Chrome runs it at most every 12 hours, less often for sites you rarely use, and only on a network it has seen before. '
                    + 'The first run may take days. To run it now: developer tools → Application → Service workers → Periodic sync, '
                    + `tag ${REFRESH}.`),
                ctx.button('Register', async () => {
                    const { periodicSync } = await registration();
                    await periodicSync.register(REFRESH, { minInterval: PERIOD });
                    await LabDB.put('kv', Date.now(), 'periodic-since');
                    ctx.line('Registered. It counts when the worker has been woken for the first time.');
                    await update();
                }, 'primary'),
                ctx.button('Unregister', async () => {
                    await (await registration()).periodicSync.unregister(REFRESH);
                    ctx.line('Unregistered');
                    await update();
                }),
                status
            ];
        },
        reset: () => quietly(() => reg?.periodicSync?.unregister(REFRESH))
    });

    // ---- background fetch
    const canFetch = onRegistration('backgroundFetch');
    // Other tools of this site, several times over: big enough to watch, without adding a big file to the repository.
    const TOOLS = ['bedjet-bluetooth-control', 'einkaufszettel/index', 'solitaire/index', 'dorfromantik-sakura-score', 'exercise-timer'];
    const DOWNLOADS = [1, 2, 3, 4, 5].flatMap(copy => TOOLS.map(tool => `../${tool}.html?copy=${copy}`));
    // Only for the bar. As downloadTotal it would have to be exact: Chrome aborts a download that gets bigger.
    const ABOUT = 4.6e6;

    const ownFetches = async manager => (await manager.getIds()).filter(id => id.startsWith(DOWNLOAD));

    register({
        id: 'background-fetch',
        group: 'background',
        title: 'Background Fetch',
        what: 'Downloads big files with a progress display in the browser or system. It goes on when the page is closed and pauses when you are offline.',
        where: 'Chromium browsers.',
        docs: `${MDN}Background_Fetch_API`,
        support: async () => {
            if (!canFetch) return 'no';
            return await permission('background-fetch') === 'denied'
                ? ['blocked', 'Automatic downloads or background fetches are switched off for this site.'] : 'ready';
        },
        render: ctx => {
            if (!canFetch) return [];
            const bar = h('progress', { max: ABOUT, value: 0, 'aria-label': 'Download progress', hidden: true });
            const text = h('p', { hidden: true });

            function follow(fetch) {
                const show = () => {
                    bar.hidden = text.hidden = false;
                    bar.value = fetch.result === 'success' ? ABOUT : Math.min(fetch.downloaded, ABOUT * .99);
                    text.textContent = fetch.result === 'success' ? `Finished: ${megabytes(fetch.downloaded)}`
                        : fetch.result ? `Stopped: ${fetch.failureReason}`
                        : `${megabytes(fetch.downloaded)} of about ${megabytes(ABOUT)}. The browser reports progress only now and then.`;
                };
                fetch.addEventListener('progress', show);
                show();
            }

            quietly(async () => {
                const { backgroundFetch } = await registration();
                for (const id of await ownFetches(backgroundFetch)) follow(await backgroundFetch.get(id));
            });
            onWorker(({ entry }) => {
                if (entry?.feature === 'background-fetch') ctx.line(entry.text, entry.kind === 'backgroundfetchsuccess' ? 'success' : 'warn');
            });

            return [
                h('p', {}, `Fetches ${plural(DOWNLOADS.length, 'file')} of this site, about ${megabytes(ABOUT)}. The worker stores them, measures them and deletes them again. Close the page meanwhile, if you like.`),
                ctx.button('Start the download', async () => {
                    const { backgroundFetch } = await registration();
                    if ((await ownFetches(backgroundFetch)).length) return ctx.line('A download is still running', 'warn');
                    follow(await backgroundFetch.fetch(`${DOWNLOAD}${Date.now()}`, DOWNLOADS, { title: 'PWA Lab: test download', icons: ICONS }));
                    ctx.line('Started');
                }, 'primary'),
                ctx.button('Cancel', async () => {
                    const { backgroundFetch } = await registration();
                    const ids = await ownFetches(backgroundFetch);
                    if (!ids.length) return ctx.line('No download is running', 'warn');
                    for (const id of ids) await (await backgroundFetch.get(id)).abort();
                }),
                bar, text
            ];
        },
        reset: () => quietly(async () => {
            for (const id of await ownFetches(reg.backgroundFetch)) await (await reg.backgroundFetch.get(id)).abort();
        })
    });

    // ---- content index
    const canIndex = onRegistration('index');
    const ARTICLE = 'pwa-lab-article';

    register({
        id: 'content-index',
        group: 'background',
        title: 'Content Index',
        what: 'Tells the browser which pages work offline. Chrome lists them on its Downloads page, where you can open or delete them.',
        where: 'Chromium browsers on Android.',
        docs: `${MDN}Content_Index_API`,
        support: () => canIndex ? 'ready' : ['no', 'Only Chromium browsers on Android have it.'],
        render: ctx => {
            if (!canIndex) return [];
            return [
                ctx.button('Add an entry', async () => {
                    const { index } = await registration();
                    await index.add({
                        id: ARTICLE, title: 'PWA Lab, offline', description: 'Added by the Content Index demo', category: 'article',
                        url: './#content-index', icons: ICONS
                    });
                    ctx.line(`The index now holds ${plural((await index.getAll()).length, 'entry', 'entries')}. Delete it in the browser's list, and the worker will notice.`);
                    ctx.confirm('Is "PWA Lab, offline" on the Downloads page of the browser?', 'Entry listed by the browser');
                }, 'primary'),
                ctx.button('Remove it', async () => {
                    const { index } = await registration();
                    await index.delete(ARTICLE);
                    ctx.line(`The index now holds ${plural((await index.getAll()).length, 'entry', 'entries')}`);
                })
            ];
        },
        reset: () => quietly(() => reg?.index?.delete(ARTICLE))
    });

    // ---- what the worker did
    register({
        id: 'worker-log',
        group: 'background',
        title: 'What the worker did',
        what: 'The worker writes down every event it handles. Entries marked "no lab window open" happened while PWA Lab was closed.',
        where: 'Every browser with service workers.',
        docs: `${MDN}Service_Worker_API`,
        support: () => 'serviceWorker' in navigator ? 'ready' : 'no',
        render: ctx => {
            const list = h('pre', { tabindex: 0, 'aria-label': 'Worker events, newest first' });
            const update = () => quietly(async () => {
                const events = (await LabDB.all('events')).reverse();
                list.textContent = events.slice(0, 60).map(e => `${time(e.t)}  ${e.kind}: ${e.text}`).join('\n') || 'Nothing yet';
            });
            onWorker(({ type }) => { if (type === 'event') update(); });
            update();
            return [
                h('p', {}, 'Press the button and close every PWA Lab window within ten seconds. The entry is here when you come back, and with notifications allowed you get one.'),
                ctx.button('Wake me in 10 seconds', async () => {
                    await Lab.sw('background-later', { ms: 10000, title: 'PWA Lab ran without a window', body: 'The worker was asked to wait ten seconds.', row: 'worker-log' });
                    ctx.line('The worker is counting. Close this window now.');
                }, 'primary'),
                ctx.button('Clear the list', async () => { await LabDB.clear('events'); await update(); }),
                list
            ];
        }
    });

    // ================================================================ notifications

    const SETTINGS = 'Notifications are blocked for this whole site. Only you can allow them again, in the site settings of the browser.';

    function notifySupport(available = true, missing = '') {
        return () => {
            if (!canNotify) return iosTab ? ['install', 'On iPhone and iPad only apps on the Home Screen may notify.'] : 'no';
            if (!available) return ['no', missing];
            if (Notification.permission === 'denied') return ['blocked', SETTINGS];
            return Notification.permission === 'granted' ? 'ready' : ['ready', `The first click asks for permission. ${SITE_WIDE}`];
        };
    }

    // Browsers show the prompt only for a click: call this before any other await.
    async function allowed() {
        if (Notification.permission === 'default') await Notification.requestPermission();
        if (Notification.permission !== 'granted') {
            throw new Error(Notification.permission === 'denied' ? SETTINGS : 'The question was closed without an answer');
        }
    }

    async function show(title, { row, ...options }) {
        await allowed();
        const target = await registration();
        await target.showNotification(title, {
            icon: 'icons/icon-192.png', badge: 'icons/monochrome-512.png', ...options, data: { shown: Date.now(), row }
        });
        return target;
    }

    // An address with a one-time number: whoever opens it came through the notification and not through a bookmark.
    async function ticket(row) {
        const id = crypto.randomUUID();
        await LabDB.put('kv', { id, row, t: Date.now() }, 'notification-ticket');
        return new URL(`./?ticket=${id}#${row}`, Lab.SCOPE).href;
    }

    async function redeem() {
        const url = new URL(location.href);
        const id = url.searchParams.get('ticket');
        if (!id) return;
        url.searchParams.delete('ticket');
        history.replaceState(history.state, '', url);
        const known = await LabDB.get('kv', 'notification-ticket');
        if (known?.id !== id) return;
        await LabDB.delete('kv', 'notification-ticket');
        const clicks = (await LabDB.all('events')).filter(e => e.kind === 'notificationclick' && e.t > known.t);
        await Lab.prove(known.row, `The click opened the address in the notification ${((Date.now() - known.t) / 1000).toFixed(1)} s after it was made`
            + (clicks.length ? '' : ', the worker saw no click'));
    }

    register({
        id: 'notification-permission',
        group: 'notify',
        title: 'Permission',
        what: 'A site has to ask before it may notify, and you can take the answer back in the browser settings.',
        where: 'Every browser; on iPhone and iPad only from the Home Screen.',
        docs: `${MDN}Notification/requestPermission_static`,
        support: notifySupport(),
        init: async () => {
            const update = () => { Lab.refreshAll(); Lab.environment(); };
            onPermissionChange('notifications', update);
            if (!Lab.WEB || !('serviceWorker' in navigator)) return;
            registration().catch(() => {});
            navigator.serviceWorker.addEventListener('message', ({ data }) => {
                if (data?.type === 'lab-open-row') openRow(data.id);
            });
            await redeem();
            // The number on the icon counts pushes since the last visit.
            if ('setAppBadge' in navigator) registration().then(() => Lab.sw('background-unread-clear')).catch(() => {});
        },
        render: ctx => canNotify ? [
            h('p', {}, SITE_WIDE),
            ctx.button('Ask for permission', async () => {
                const before = Notification.permission;
                const answer = await Notification.requestPermission();
                await Lab.refreshAll();
                await Lab.environment();
                if (answer === 'granted' && before === 'granted') {
                    ctx.line('Already granted earlier, maybe through another tool on this site. The browser does not ask twice, so this proves nothing.', 'warn');
                } else if (answer === 'granted') {
                    ctx.prove(`Permission went from "${before}" to "granted"`);
                } else {
                    ctx.line(answer === 'denied' ? SETTINGS : 'No answer. The browser may refuse to ask again after a few of these.', 'warn');
                }
            }, 'primary')
        ] : []
    });

    register({
        id: 'notifications',
        group: 'notify',
        title: 'Local notification',
        what: 'The page shows a notification without any server. Switch options on and off to see which ones your system respects.',
        where: 'Every browser, with very different options.',
        docs: `${MDN}ServiceWorkerRegistration/showNotification`,
        support: notifySupport(),
        render: ctx => {
            if (!canNotify) return [];
            const title = h('input', { type: 'text', value: 'PWA Lab', 'aria-label': 'Title' });
            const body = h('input', { type: 'text', value: 'A notification made by this page', 'aria-label': 'Text' });
            const OPTIONS = {
                icon: ['Icon', true, 'icons/icon-192.png'],
                badge: ['Small status bar icon', true, 'icons/monochrome-512.png'],
                image: ['Large image', false, 'icons/icon-512.png'],
                actions: ['Two buttons', true, [{ action: 'open', title: 'Open the lab' }, { action: 'quiet', title: 'Tell the worker' }]],
                tag: ['Replace the last one', true, 'pwa-lab-local'],
                renotify: ['Alert again when replacing', false, true],
                requireInteraction: ['Stay until clicked', false, true],
                silent: ['Silent', false, true],
                timestamp: ['Dated one hour ago', false]
            };
            const boxes = Object.fromEntries(Object.entries(OPTIONS).map(([key, [, on]]) => [key, h('input', { type: 'checkbox', checked: on })]));
            const chosen = () => Object.keys(OPTIONS).filter(key => boxes[key].checked);
            // renotify without tag is a TypeError in Chrome.
            boxes.renotify.addEventListener('change', () => { if (boxes.renotify.checked) boxes.tag.checked = true; });
            boxes.tag.addEventListener('change', () => { if (!boxes.tag.checked) boxes.renotify.checked = false; });

            return [
                title, body,
                h('div', { class: 'wide bg-options' }, Object.entries(OPTIONS).map(([key, [label]]) => h('label', {}, boxes[key], label))),
                ctx.button('Show it', async () => {
                    const keys = chosen();
                    const options = Object.fromEntries(keys.map(key => [key, key === 'timestamp' ? Date.now() - 3600e3 : OPTIONS[key][2]]));
                    await show(title.value, { body: body.value, icon: undefined, badge: undefined, ...options, row: 'notifications' });
                    const ignored = keys.filter(key => !inPrototype(key));
                    if (ignored.length) ctx.line(`This browser does not know: ${ignored.join(', ')}`, 'warn');
                    ctx.confirm('Did the notification appear?', `Notification with ${keys.filter(key => !ignored.includes(key)).join(', ') || 'text only'}`);
                }, 'primary'),
                ctx.button('Close all', async () => {
                    const closed = await Lab.sw('background-close-all');
                    ctx.line(closed ? `Closed ${plural(closed, 'notification')} of PWA Lab` : 'No notification of PWA Lab is open');
                })
            ];
        },
        reset: () => quietly(async () => { for (const n of await reg.getNotifications()) n.close(); })
    });

    // The worker's proof arrives by itself; until then the row says what to do.
    const waitForUser = (ctx, title, options, todo, kind = 'primary') => ctx.button(title, async () => {
        await show('PWA Lab', options);
        ctx.line(todo);
    }, kind);

    register({
        id: 'notification-click',
        group: 'notify',
        title: 'Clicks and buttons',
        what: 'The worker receives the click, also when the app is closed. It brings an open lab window to the front or opens a new one.',
        where: 'Every browser; buttons not in Safari.',
        docs: `${MDN}ServiceWorkerGlobalScope/notificationclick_event`,
        support: notifySupport(),
        render: ctx => canNotify ? [
            waitForUser(ctx, 'Show a notification to click', {
                row: 'notification-click', tag: 'pwa-lab-click', requireInteraction: true,
                body: 'Click me, from another tab or with the lab closed',
                actions: [{ action: 'open', title: 'Open the lab' }, { action: 'quiet', title: 'Tell the worker' }]
            }, 'Now click the notification or one of its buttons')
        ] : []
    });

    register({
        id: 'notification-close',
        group: 'notify',
        title: 'Dismissed notifications',
        what: 'The worker also learns that a notification was swiped away or closed without a click.',
        where: 'Chromium browsers and Firefox, if the system reports it.',
        docs: `${MDN}ServiceWorkerGlobalScope/notificationclose_event`,
        support: notifySupport(),
        render: ctx => canNotify ? [
            waitForUser(ctx, 'Show a notification to dismiss', {
                row: 'notification-close', requireInteraction: true, body: 'Close me or swipe me away'
            }, 'Now dismiss the notification, without clicking on it')
        ] : []
    });

    // The constructor reads the members of its options in alphabetical order. "type" of an action is read only by
    // browsers that know it, and the getter of "body" ends the call before anything is shown.
    function readsActionType() {
        let read = false;
        try {
            new Notification('', {
                actions: [{ action: 'a', title: 'a', get type() { read = true; return 'text'; } }],
                get body() { throw new Error('stop'); }
            });
        } catch { /* always */ }
        return read;
    }

    register({
        id: 'notification-reply',
        group: 'notify',
        title: 'Reply in the notification',
        what: 'A text field inside the notification. What you type goes straight to the worker, no window opens.',
        where: 'Chromium browsers on Android, Windows, macOS and ChromeOS; on Linux it depends on the desktop.',
        docs: 'https://chromestatus.com/feature/5743740178137088',
        support: notifySupport(canNotify && readsActionType(), 'This browser would show a plain button instead of the text field.'),
        render: ctx => canNotify ? [
            waitForUser(ctx, 'Show a notification to answer', {
                row: 'notification-reply', tag: 'pwa-lab-reply', requireInteraction: true, body: 'How is the weather?',
                actions: [{ action: 'reply', type: 'text', title: 'Reply', placeholder: 'Type an answer' }]
            }, 'Now type a reply into the notification')
        ] : []
    });

    register({
        id: 'notification-navigate',
        group: 'notify',
        title: 'Notification that is a link',
        what: 'The notification carries an address. The browser opens it on its own, without starting the worker.',
        where: 'Firefox, Safari.',
        docs: `${MDN}Notification/navigate`,
        support: notifySupport(inPrototype('navigate'), 'This browser ignores the address and asks the worker instead.'),
        render: ctx => inPrototype('navigate') ? [
            ctx.button('Show a notification with an address', async () => {
                await allowed();
                await show('PWA Lab', { row: 'notification-navigate', tag: 'pwa-lab-navigate', body: 'Click to open the address', navigate: await ticket('notification-navigate') });
                ctx.line('Now click the notification');
            }, 'primary')
        ] : []
    });

    register({
        id: 'worker-badge',
        group: 'notify',
        title: 'Badge from the worker',
        what: 'The worker changes the number on the app icon while no window is open. Every push message below adds one, and opening the lab clears it.',
        where: 'Installed app on Windows, macOS, ChromeOS and iOS.',
        docs: `${MDN}WorkerNavigator/setAppBadge`,
        support: () => {
            if (!('setAppBadge' in navigator)) return 'no';
            if (/Linux/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent)) return ['no', 'Browsers on Linux accept the call and draw nothing.'];
            return Lab.installed() ? 'ready' : ['install', 'Without an app icon there is nothing to put a badge on.'];
        },
        render: ctx => 'setAppBadge' in navigator ? [
            ctx.button('Set 5 in ten seconds', async () => {
                await Lab.sw('background-badge', { count: 5, ms: 10000 });
                ctx.line('The worker is counting. Close the window and watch the icon.');
                ctx.confirm('Did a 5 appear on the app icon after ten seconds?', 'Badge 5 set by the worker');
            }, 'primary'),
            ctx.button('Clear', async () => { await navigator.clearAppBadge(); ctx.line('Cleared'); })
        ] : [],
        reset: () => quietly(() => navigator.clearAppBadge?.())
    });

    // ---- push
    const pushSupport = (available, missing) => {
        const base = notifySupport(available, missing);
        return () => canPush || iosTab ? base() : 'no';
    };

    // Kept for the life of the database: a second key would lock us out of the existing subscription.
    async function vapid() {
        let keys = await LabDB.get('kv', 'vapid');
        if (!keys) await LabDB.put('kv', keys = await WebPush.generateKeys(), 'vapid');
        return keys;
    }

    const hostOf = sub => new URL(sub.endpoint).host;

    async function subscribe(ctx) {
        await allowed();
        const [{ pushManager }, keys] = [await registration(), await vapid()];
        let sub = await pushManager.getSubscription();
        const { applicationServerKey } = sub?.options ?? {};
        if (sub && applicationServerKey && !WebPush.sameKey(applicationServerKey, keys.publicKey)) {
            ctx.line('The old subscription belongs to a key that is gone. Replacing it.', 'warn');
            await sub.unsubscribe();
            sub = null;
        }
        if (!sub) {
            try {
                sub = await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keys.publicKey });
            } catch (err) {
                // An unreachable push service is an AbortError, which ctx.fail() would report as "Cancelled".
                if (err.name === 'AbortError') throw new Error(`The browser could not register at its push service (${err.message})`);
                throw err;
            }
            await LabDB.put('kv', Date.now(), 'push-since');
        }
        dispatchEvent(new CustomEvent('lab:push'));
        return { sub, keys };
    }

    register({
        id: 'push-subscribe',
        group: 'notify',
        title: 'Push subscription',
        what: 'The browser opens a mailbox for this app at the push service of its maker. Whoever knows the address and holds the key can send to it.',
        where: 'Every browser; on iPhone and iPad only from the Home Screen.',
        docs: `${MDN}PushManager/subscribe`,
        support: pushSupport(),
        render: ctx => {
            if (!canPush) return [];
            const status = h('p');
            const update = () => quietly(async () => {
                const sub = await (await registration()).pushManager.getSubscription();
                const since = await LabDB.get('kv', 'push-since');
                status.textContent = !sub ? 'Not subscribed' : `Subscribed at ${hostOf(sub)}`
                    + (since ? ` since ${time(since)}${since < performance.timeOrigin ? ', before this page was loaded' : ''}` : '')
                    + `, ${sub.expirationTime ? `expires ${time(sub.expirationTime)}` : 'no expiry date'}`;
            });
            addEventListener('lab:push', update);
            workerDid('push-change', update);
            update();
            return [
                h('p', {}, 'The signing key is made in this browser and stays here. The address is a secret of this device, so only its host is shown.'),
                ctx.button('Subscribe', async () => {
                    const { sub } = await subscribe(ctx);
                    ctx.prove(`Subscribed at ${hostOf(sub)}, ${sub.expirationTime ? `expires ${time(sub.expirationTime)}` : 'no expiry date'}`);
                }, 'primary'),
                ctx.button('Subscribe with another key', async () => {
                    const { sub } = await subscribe(ctx);
                    const { publicKey } = await WebPush.generateKeys();
                    try {
                        await (await registration()).pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
                        ctx.line('The browser accepted a second key. That is unusual.', 'warn');
                        await sub.unsubscribe();
                    } catch (err) {
                        ctx.line(`Refused with ${err.name}, as it should be: one app, one key. Unsubscribe first to change it.`);
                    }
                }),
                ctx.button('Unsubscribe', async () => {
                    const sub = await (await registration()).pushManager.getSubscription();
                    if (!sub) return ctx.line('There is no subscription', 'warn');
                    ctx.line(await sub.unsubscribe() ? 'Unsubscribed. The old address is dead.' : 'The browser did not unsubscribe', 'info');
                    dispatchEvent(new CustomEvent('lab:push'));
                }),
                status
            ];
        }
    });

    // ---- sending
    const SUBJECT = new URL('../', Lab.SCOPE).href;

    async function build(ctx, message, id, via, contentType) {
        const { sub, keys } = await subscribe(ctx);
        // Services refuse http: subjects, which only a local test has.
        const subject = SUBJECT.startsWith('https:') ? SUBJECT : undefined;
        const request = await WebPush.request(sub, message, keys, { subject, contentType });
        await LabDB.put('kv', { id, t: Date.now(), via, host: hostOf(sub) }, 'push-sent');
        return { request, host: hostOf(sub) };
    }

    // True if the push service took the message.
    async function post(ctx, { request, host }) {
        let res;
        try {
            res = await fetch(request.url, request);
        } catch {
            ctx.line(navigator.onLine
                ? `${host} gave the page no answer it may read. Mozilla's push service lets web pages send, those of Google and Apple expect a server. Your terminal can be that server: copy the curl command.`
                : 'You are offline', 'warn');
            return false;
        }
        if (res.ok) ctx.line(`${host} accepted the message (${res.status})`);
        else ctx.line(`${host} refused the message: ${res.status} ${await res.text()}`, 'error');
        return res.ok;
    }

    const CURL_WARNING = 'The curl command contains the push address and a signature that is valid for 12 hours. Whoever has both can send you this message again, so do not post it anywhere. Unsubscribing makes it useless.';

    function curlButton(ctx, demo, make, after = () => {}) {
        return ctx.button('Copy curl command', async () => {
            demo.querySelector('.curl')?.remove();
            // The clipboard needs the click, the encryption needs time: hand over a promise.
            const command = allowed().then(make).then(({ request }) => WebPush.curl(request));
            try {
                const blob = command.then(text => new Blob([text], { type: 'text/plain' }));
                await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })]);
                ctx.line('Copied. Run it in a terminal on any Unix-like system.');
            } catch {
                const text = await command;            // throws here if building it was the problem
                demo.append(h('textarea', { class: 'curl', rows: 6, readOnly: true, 'aria-label': 'curl command' }, text));
                ctx.line('The clipboard is not available. Copy the command from the field.', 'warn');
            }
            await after();
        });
    }

    register({
        id: 'push-self',
        group: 'notify',
        title: 'Push message to yourself',
        what: 'The page encrypts and signs a push message and sends it through the push service back to this device. No server of ours is involved.',
        where: 'Firefox sends from the page. Elsewhere a terminal has to send.',
        docs: 'https://www.rfc-editor.org/rfc/rfc8291.html',
        support: pushSupport(),
        render: (ctx, demo) => {
            if (!canPush) return [];
            const input = h('input', { type: 'text', value: 'Sent by my own browser', 'aria-label': 'Message' });
            const compose = via => {
                const id = crypto.randomUUID();
                return build(ctx, { id, title: 'Push from PWA Lab', body: input.value }, id, via);
            };
            return [
                input,
                ctx.button('Send from this page', async () => {
                    await allowed();
                    if (await post(ctx, await compose('page'))) ctx.line('Waiting for the push event in the worker');
                }, 'primary'),
                curlButton(ctx, demo, () => compose('curl')),
                ctx.button('Dry run', async () => {
                    await allowed();
                    await Lab.sw('background-push-dry-run', JSON.stringify({ title: 'Dry run', body: input.value }));
                    ctx.line('The worker handled a made-up message. No push service was involved, so this does not count.', 'warn');
                }),
                h('p', { class: 'why' }, CURL_WARNING)
            ];
        }
    });

    // window.pushManager came with Declarative Web Push. It is only the feature test: it subscribes the whole site.
    const canDeclare = Lab.WEB && 'pushManager' in globalThis;

    async function watchDeclarative(ctx, id, started, ms) {
        const target = await registration();
        while (Date.now() - started < ms) {
            const [found] = await target.getNotifications({ tag: id });
            const age = Date.now() - started;
            if (found) await sleep(500);               // the worker shows first and records second, if it is the one who shows
            const arrived = await LabDB.get('kv', 'push-arrived');
            if (arrived?.id === id) return ctx.line('The message came as an ordinary push event, and the worker had to show it.', 'warn');
            if (found) return ctx.prove(`The browser showed "${found.title}" ${(age / 1000).toFixed(1)} s after it was made, the worker got no push event`);
            await sleep(250);
        }
        ctx.line('No notification has arrived so far. Click it when it does, that counts too.', 'warn');
    }

    register({
        id: 'push-declarative',
        group: 'notify',
        title: 'Declarative Web Push',
        what: 'A push message that already contains the finished notification. The browser shows it without running any code of the app.',
        where: 'Safari 18.4 or newer and Firefox 162 or newer.',
        docs: 'https://webkit.org/blog/16535/meet-declarative-web-push/',
        support: pushSupport(canDeclare, 'This browser hands such messages to the worker like any other push.'),
        render: (ctx, demo) => {
            if (!canPush || !canDeclare) return [];
            let id, started;
            const compose = async via => {
                id = crypto.randomUUID();
                started = Date.now();
                const notification = { title: 'Declarative push', body: 'Shown by the browser itself. Click me.', tag: id, navigate: await ticket('push-declarative') };
                return build(ctx, { web_push: 8030, mutable: false, notification }, id, via, 'application/notification+json');
            };
            return [
                ctx.button('Send from this page', async () => {
                    await allowed();
                    if (await post(ctx, await compose('page'))) await watchDeclarative(ctx, id, started, 20000);
                }, 'primary'),
                curlButton(ctx, demo, () => compose('curl'), () => { watchDeclarative(ctx, id, started, 300000).catch(ctx.fail); }),
                h('p', { class: 'why' }, CURL_WARNING)
            ];
        }
    });

    register({
        id: 'push-change',
        group: 'notify',
        title: 'Lost push subscription',
        what: 'If the browser drops the subscription, it wakes the worker, and the worker subscribes again. Otherwise pushes would stop without anyone noticing.',
        where: 'Chrome 138 or newer, Firefox, Safari.',
        docs: `${MDN}ServiceWorkerGlobalScope/pushsubscriptionchange_event`,
        support: () => {
            const state = pushSupport()();
            return state === 'ready' || state[0] === 'ready' ? ['manual', 'Only the browser can start this.'] : state;
        },
        render: () => canPush ? [
            h('p', {}, 'In Chrome: subscribe above, block notifications in the site settings, then allow them again. '
                + 'Other browsers do it when they retire an address, which may take months.')
        ] : []
    });
})();

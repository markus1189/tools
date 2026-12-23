// Sync, downloads, notifications and push. Any of these may run with no page open, so all of them write to the event log.
{
    const OUTBOX = 'pwa-lab-outbox';
    const REFRESH = 'pwa-lab-refresh';
    const DOWNLOAD = 'pwa-lab-dl-';                     // followed by the start time
    const DOWNLOAD_CACHE = `${LabSW.PREFIX}downloads`;
    const ICONS = { icon: 'icons/icon-192.png', badge: 'icons/monochrome-512.png' };
    const DECLARATIVE = 8030;                           // the "web_push" number of RFC 8030 messages

    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
    const seconds = ms => ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;

    // clients of this origin include the tabs of all other tools
    async function labWindows() {
        const all = await clients.matchAll({ type: 'window', includeUncontrolled: true });
        return all.filter(c => c.url.startsWith(registration.scope) && c.frameType !== 'nested');
    }

    async function report(event, text, feature, open) {
        open ??= (await labWindows()).length;
        const where = open ? `${plural(open, 'lab window')} open` : 'no lab window open';
        await LabSW.event(event.type, `${text} (${where})`, feature);
        if (!open && event.isTrusted) await LabSW.prove('worker-log', `"${event.type}" ran in the worker with no lab window open`);
        return where;
    }

    async function notify(title, options = {}) {
        if (Notification.permission !== 'granted') return;
        await registration.showNotification(title, { ...ICONS, ...options, data: { shown: Date.now(), ...options.data } });
    }

    async function notifyIfHidden(title, options) {
        if (!(await labWindows()).some(c => c.visibilityState === 'visible')) await notify(title, options);
    }

    // ---- background sync
    let flushing = null;

    // The page flushes too, in browsers without sync. Both share one run, or entries would be sent twice.
    const flush = () => flushing ??= send().finally(() => { flushing = null; });

    async function send() {
        const items = await LabDB.all('outbox');
        if (!items.length) return { sent: 0, waited: 0 };
        // There is no server that could take the entries. What makes this real is that the request needs the network.
        const res = await fetch(`js/db.js?outbox=${Date.now()}`, { cache: 'no-store' });
        if (!res.ok) throw new Error(`the site answered ${res.status}`);
        for (const { n } of items) await LabDB.delete('outbox', n);
        return { sent: items.length, waited: Date.now() - Math.min(...items.map(i => i.t)) };
    }

    addEventListener('sync', event => {
        if (event.tag === OUTBOX) event.waitUntil(onSync(event));
    });

    async function onSync(event) {
        try {
            const { sent, waited } = await flush();
            if (!sent) return report(event, 'The outbox was empty', 'background-sync');
            const text = `Sent ${plural(sent, 'entry', 'entries')}, the oldest had waited ${seconds(waited)}`;
            const where = await report(event, text, 'background-sync');
            if (event.isTrusted) await LabSW.prove('background-sync', `${text}, ${where}`);
            await notifyIfHidden('Outbox sent', { body: text, tag: 'pwa-lab-outbox', data: { row: 'background-sync' } });
        } catch (err) {
            await report(event, `Sending failed (${err.message}), ${event.lastChance ? 'the browser gives up' : 'the browser will try again'}`, 'background-sync');
            throw err;                                  // a rejected waitUntil is what asks for the retry
        }
    }

    LabSW.on('background-outbox', flush);

    // ---- periodic sync
    addEventListener('periodicsync', event => {
        if (event.tag === REFRESH) event.waitUntil(onPeriodicSync(event));
    });

    async function onPeriodicSync(event) {
        const res = await fetch('./', { cache: 'no-store' });
        const published = res.headers.get('last-modified') ?? 'unknown';
        const since = await LabDB.get('kv', 'periodic-since');
        await LabDB.put('kv', Date.now(), 'periodic-since');
        const text = `Asked the site for its version: ${published}` + (since ? `, ${seconds(Date.now() - since)} after the last run or registration` : '');
        const where = await report(event, text, 'periodic-sync');
        if (event.isTrusted) await LabSW.prove('periodic-sync', `${text}, ${where}`);
    }

    // ---- background fetch
    const mine = event => event.registration.id.startsWith(DOWNLOAD);
    const megabytes = n => `${(n / 1e6).toFixed(1)} MB`;

    addEventListener('backgroundfetchsuccess', event => { if (mine(event)) event.waitUntil(onDownloaded(event)); });
    addEventListener('backgroundfetchfail', event => { if (mine(event)) event.waitUntil(onDownloadFailed(event)); });
    addEventListener('backgroundfetchabort', event => {
        if (mine(event)) event.waitUntil(report(event, 'The download was cancelled', 'background-fetch'));
    });
    addEventListener('backgroundfetchclick', event => { if (mine(event)) event.waitUntil(openRow('background-fetch')); });

    async function onDownloaded(event) {
        const { id } = event.registration;
        let size = 0, files = 0;
        try {
            // The records vanish with this event, so whatever should stay has to be copied now.
            const cache = await caches.open(DOWNLOAD_CACHE);
            for (const record of await event.registration.matchAll()) {
                await cache.put(record.request, await record.responseReady);
                size += (await (await cache.match(record.request)).blob()).size;
                files++;
            }
        } finally {
            await caches.delete(DOWNLOAD_CACHE);
        }
        const text = `${plural(files, 'file')}, ${megabytes(size)} stored after ${seconds(Date.now() - id.slice(DOWNLOAD.length))}, then deleted again`;
        await event.updateUI({ title: `PWA Lab: ${megabytes(size)} downloaded` });
        const where = await report(event, text, 'background-fetch');
        await LabSW.prove('background-fetch', `${text}, ${where}`);
    }

    async function onDownloadFailed(event) {
        await report(event, `The download failed: ${event.registration.failureReason}`, 'background-fetch');
        await event.updateUI({ title: 'PWA Lab: download failed' });
    }

    // ---- content index
    addEventListener('contentdelete', event => event.waitUntil((async () => {
        await report(event, `The user deleted "${event.id}" from the browser's list`, 'content-index');
        await LabSW.prove('content-index', `"${event.id}" was deleted in the browser's own list and the worker was told`);
    })()));

    // ---- notifications
    async function openRow(id) {
        const home = new URL(registration.scope).pathname;
        const windows = (await labWindows()).filter(c => [home, `${home}index.html`].includes(new URL(c.url).pathname));
        const target = windows.find(c => c.focused) ?? windows.find(c => c.visibilityState === 'visible') ?? windows[0];
        if (target) {
            try {
                const client = await target.focus();
                client.postMessage({ type: 'lab-open-row', id });
                return `the open lab window came to the front${client.focused ? '' : ' (the browser reports it as not focused)'}`;
            } catch { /* the window closed meanwhile, or the browser forbids focus(): open a new one */ }
        }
        try {
            return await clients.openWindow(`./#${id}`) ? 'a new lab window opened' : 'the browser opened no window';
        } catch (err) {
            return `the browser refused to open a window (${err.message})`;
        }
    }

    // Firefox reports a close() by code and the end of a clicked notification as notificationclose, too.
    const closedByCode = new Set();
    const close = notification => {
        closedByCode.add(notification.data?.shown);
        notification.close();
    };

    LabSW.on('background-close-all', async () => {
        const open = await registration.getNotifications();
        open.forEach(close);
        return open.length;
    });

    addEventListener('notificationclick', event => {
        close(event.notification);                      // Android leaves it open otherwise
        event.waitUntil(onClick(event));
    });

    async function onClick(event) {
        const { title, data } = event.notification;
        const open = (await labWindows()).length;
        const age = data?.shown ? `${seconds(Date.now() - data.shown)} after it was shown` : '';
        // Chrome on Linux delivers a typed reply without the name of the button.
        if (event.action === 'reply' || event.reply) {
            const text = event.reply?.trim();
            await report(event, text ? `Reply with ${text.length} characters` : 'The reply button came without text', 'notification-reply');
            if (!text) return openRow('notification-reply');
            await LabSW.prove('notification-reply', `A reply of ${text.length} characters typed into the notification reached the worker ${age}`);
            return notifyIfHidden('The worker got your reply', { body: text, tag: 'pwa-lab-reply', data: { row: 'notification-reply' } });
        }
        const what = event.action ? `Button "${event.action}" of "${title}"` : `"${title}"`;
        // Window first: Firefox allows focus() and openWindow() for one second after the click only.
        const effect = event.action === 'quiet' ? 'only the worker ran, no window was touched' : await openRow(data?.row ?? 'notification-click');
        await clearUnread();
        await report(event, `${what} clicked ${age}: ${effect}`, 'notification-click', open);
        await LabSW.prove('notification-click', `${what} clicked ${age}: ${effect}`);
    }

    addEventListener('notificationclose', event => event.waitUntil((async () => {
        const { title, data } = event.notification;
        if (closedByCode.delete(data?.shown)) return;
        const text = `"${title}" went away without a click` + (data?.shown ? ` ${seconds(Date.now() - data.shown)} after it was shown` : '');
        await report(event, text, 'notification-close');
        // Others may only have been replaced by a newer one with the same tag. The one from this row has none.
        if (data?.row === 'notification-close') await LabSW.prove('notification-close', text);
    })()));

    // Resolves with the reply at once; the page gives up on an answer after 10 s. waitUntil keeps the worker alive.
    LabSW.on('background-later', ({ ms, title, body, row }, event) => {
        event.waitUntil(sleep(ms).then(async () => {
            const where = (await labWindows()).length ? 'the lab was still open' : 'no lab window was open';
            await notify(title, { body: `${body} When it ran, ${where}.`, tag: 'pwa-lab-later', data: { row } });
            await report({ type: 'timer', isTrusted: true }, `Showed "${title}" ${seconds(ms)} after the page asked`, row);
        }));
        return true;
    });

    // ---- badge
    async function clearUnread() {
        if (!await LabDB.get('kv', 'unread')) return;
        await LabDB.delete('kv', 'unread');
        await navigator.clearAppBadge?.();
    }

    async function countUnread() {
        if (!navigator.setAppBadge) return;
        const unread = (await LabDB.get('kv', 'unread') ?? 0) + 1;
        await LabDB.put('kv', unread, 'unread');
        await navigator.setAppBadge(unread);
    }

    LabSW.on('background-badge', async ({ count, ms }, event) => {
        if (!navigator.setAppBadge) throw new Error('This worker has no setAppBadge()');
        event.waitUntil(sleep(ms).then(() => navigator.setAppBadge(count))
            .then(() => LabSW.event('badge', `The worker set the badge to ${count}`, 'worker-badge')));
        return true;
    });
    LabSW.on('background-unread-clear', clearUnread);

    // ---- push
    addEventListener('push', event => event.waitUntil(onPush(event, event.data?.text() ?? '')));

    const parse = text => {
        try {
            const message = JSON.parse(text);
            if (message && typeof message === 'object') return message;
        } catch { /* DevTools can push plain text */ }
        return { title: 'Push message', body: text };
    };

    async function onPush(event, text) {
        const arrived = Date.now();
        const message = parse(text);
        // Only browsers that do not know Declarative Web Push hand such a message to the worker.
        const declarative = message.web_push === DECLARATIVE;
        const { title, body, tag } = (declarative ? message.notification : message) ?? {};
        const id = declarative ? tag : message.id;
        // First of all, because a push without a notification costs the subscription in Safari.
        await registration.showNotification(String(title ?? 'Push message'), {
            ...ICONS, body: String(body ?? ''), tag: String(id ?? 'pwa-lab-push'),
            data: { shown: arrived, row: declarative ? 'push-declarative' : 'push-self' }
        });
        await countUnread().catch(() => {});

        const sent = await LabDB.get('kv', 'push-sent');
        const known = event.isTrusted && id !== undefined && sent?.id === id;
        await LabDB.put('kv', { id, t: arrived }, 'push-arrived');
        const origin = known ? `sent by ${sent.via}, ` : '';
        const where = await report(event, `Push "${title}", ${origin}${text.length} characters`, 'push-self');
        if (!known || declarative) return;
        const age = seconds(arrived - sent.t);
        await LabSW.prove('push-self', sent.via === 'curl'
            ? `Push event ${age} after the curl command was built, through ${sent.host}, ${where}`
            : `Round trip ${age}: page → ${sent.host} → push event in the worker, ${where}`);
    }

    // Runs the handler without a push service. A constructed PushEvent would do too, but its waitUntil() throws.
    LabSW.on('background-push-dry-run', text => onPush({ type: 'push (dry run)', isTrusted: false }, text));

    addEventListener('pushsubscriptionchange', event => event.waitUntil(onSubscriptionChange(event)));

    async function onSubscriptionChange(event) {
        let sub = event.newSubscription ?? await registration.pushManager.getSubscription();
        const keys = await LabDB.get('kv', 'vapid');
        if (!sub && keys && Notification.permission === 'granted') {
            sub = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keys.publicKey });
        }
        if (sub) await LabDB.put('kv', Date.now(), 'push-since');
        const text = `The browser dropped the push subscription${event.oldSubscription ? '' : ' (without saying which)'}; `
            + (sub ? `the worker has a new one at ${new URL(sub.endpoint).host}` : 'the worker could not get a new one');
        const where = await report(event, text, 'push-change');
        if (sub) await LabSW.prove('push-change', `${text}, ${where}`);
    }
}

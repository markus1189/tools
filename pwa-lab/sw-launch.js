// Receives POST ./share and feeds the Edge widget. Imported before sw-offline.js.
{
    const SHARE = new URL('share', registration.scope).href;
    const WIDGET = 'pwa-lab-status';
    // Any website can post a form here without a click, and the storage it fills belongs to every tool on the origin.
    const MAX_SHARE = 30e6;
    const MAX_INBOX = 120e6;
    const MAX_ENTRIES = 40;

    const files = entry => entry.files ?? [];
    const sizeOf = entry => files(entry).reduce((n, f) => n + f.size, 0) + entry.title.length + entry.text.length + entry.url.length;
    const mb = n => n < 1e6 ? `${Math.ceil(n / 1000)} kB` : `${(n / 1e6).toFixed(1)} MB`;

    // For log and evidence, which are made to be passed on: what kind of thing came, not what it says.
    function summarize(entry) {
        const count = files(entry).length;
        return [
            entry.title && 'a title', entry.text && `${entry.text.length} characters of text`, entry.url && 'a link',
            count && `${count} file${count === 1 ? '' : 's'} (${mb(files(entry).reduce((n, f) => n + f.size, 0))})`
        ].filter(Boolean).join(', ');
    }

    async function checkRoom(entry) {
        if (sizeOf(entry) > MAX_SHARE) throw new Error(`the share is larger than ${mb(MAX_SHARE)}`);
        const inbox = await LabDB.all('inbox');
        if (inbox.length >= MAX_ENTRIES || inbox.reduce((n, e) => n + sizeOf(e), sizeOf(entry)) > MAX_INBOX) {
            throw new Error('the inbox is full, delete something first');
        }
    }

    addEventListener('fetch', event => {
        if (event.request.url.split(/[?#]/)[0] !== SHARE) return;
        event.stopImmediatePropagation();
        event.respondWith(share(event.request));
    });

    // Every path ends in a redirect: the share sheet has already opened the window, and without an
    // answer it would show the 405 page of GitHub Pages.
    async function share(request) {
        if (request.method !== 'POST') return Response.redirect('./', 303);
        try {
            if (/^http/.test(request.referrer) && !request.referrer.startsWith(registration.scope)) {
                throw new Error('another website sent it, not the share sheet');
            }
            // Chrome words a broken body as “Failed to fetch”, which sends the reader looking at the network.
            const form = await request.formData().catch(() => { throw new Error('the body was not a readable form'); });
            const text = name => typeof form.get(name) === 'string' ? form.get(name) : '';
            const entry = {
                t: Date.now(),
                // The share sheet navigates without a web referrer (Android may set android-app://…). A website can hide
                // its referrer too, so the page still asks the user before it counts a share.
                via: request.mode === 'navigate' && !/^http/.test(request.referrer) ? 'share' : 'page',
                title: text('title'),
                text: text('text'),
                url: text('url'),
                // A share without files still arrives with one nameless, empty part.
                files: form.getAll('files').filter(f => typeof f !== 'string' && (f.name || f.size))
            };
            if (!entry.title && !entry.text && !entry.url && !entry.files.length) throw new Error('the share was empty');
            await checkRoom(entry);
            entry.summary = summarize(entry);
            await LabDB.put('inbox', entry);
            await LabSW.event('share', `Received ${entry.summary}`, 'share-target');
            return Response.redirect('./?from=share', 303);
        } catch (err) {
            await LabSW.event('share', `Nothing stored: ${err.message}`, 'share-target').catch(() => {});
            return Response.redirect('./?from=share&error=1', 303);
        }
    }

    async function draw(widget) {
        const template = await (await fetch(widget.definition.msAcTemplate)).text();
        const proofs = (await LabDB.all('proofs')).sort((a, b) => b.t - a.t);
        const data = {
            count: String(proofs.length),
            last: proofs[0]?.id ?? 'nothing yet',
            updated: new Date().toLocaleTimeString('en-GB')
        };
        await self.widgets.updateByTag(WIDGET, { template, data: JSON.stringify(data) });
        return data;
    }

    const installedWidget = async () => {
        const widget = await self.widgets?.getByTag(WIDGET);
        return widget?.instances?.length ? widget : null;
    };

    async function redraw() {
        const widget = await installedWidget();
        return widget && draw(widget);
    }

    addEventListener('widgetinstall', event => event.waitUntil((async () => {
        const { count } = await draw(event.widget);
        await LabSW.prove('edge-widgets', `The Widgets Board added the widget, the worker filled it with count ${count}`);
    })()));
    addEventListener('widgetresume', event => event.waitUntil(draw(event.widget)));
    addEventListener('widgetuninstall', event => event.waitUntil(LabSW.event('widget', 'Removed from the Widgets Board', 'edge-widgets')));
    addEventListener('widgetclick', event => event.waitUntil((async () => {
        if (event.action === 'open') await clients.openWindow('./');
        else await redraw();
        await LabSW.prove('edge-widgets', `The button "${event.action}" in the widget reached the worker`);
    })()));
    // A new worker may bring a new template, and the board never fetches one itself.
    addEventListener('activate', event => event.waitUntil(redraw().catch(() => {})));

    LabSW.on('launch-widget', async () => ({ available: 'widgets' in self, installed: !!await installedWidget() }));
    LabSW.on('launch-widget-update', redraw);
}

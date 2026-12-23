(() => {
    const { h } = Lab;
    const ms = value => `${value < 10 ? value.toFixed(1) : Math.round(value)}\u00a0ms`;
    const when = time => new Date(time).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
    const size = bytes => {
        const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
        const step = Math.min(units.length - 1, Math.floor(Math.log2(Math.max(bytes, 1)) / 10));
        return `${step ? (bytes / 1024 ** step).toFixed(1) : bytes} ${units[step]}`;
    };
    const random = bytes => {
        const data = new Uint8Array(bytes);
        for (let at = 0; at < bytes; at += 65536) crypto.getRandomValues(data.subarray(at, at + 65536));   // its limit per call
        return data;
    };
    const digest = async buffer => [...new Uint8Array(await crypto.subtle.digest('SHA-256', buffer))]
        .map(b => b.toString(16).padStart(2, '0')).join('');
    const hasWorker = Lab.WEB && 'serviceWorker' in navigator;
    const onWeb = test => () => !Lab.WEB ? ['no', 'Needs https:// or localhost'] : test() ? 'ready' : 'no';
    const quiet = promise => Promise.resolve(promise).catch(() => {});

    // Without the feature a row explains itself; buttons could only fail.
    const register = feature => Lab.register({
        ...feature, render: ctx => [feature.support()].flat()[0] === 'no' ? [] : feature.render(ctx)
    });

    // ---- IndexedDB
    const BLOB = 'storage-blob';
    register({
        id: 'indexeddb',
        group: 'storage',
        title: 'IndexedDB',
        what: 'A database in the browser that also stores files. The page writes one, the service worker reads it back and compares.',
        where: 'Every current browser',
        docs: 'https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API',
        support: () => 'indexedDB' in self ? 'ready' : 'no',
        render: ctx => {
            const status = h('p');
            const paint = async () => {
                const stored = await LabDB.get('kv', BLOB);
                status.textContent = stored ? `${stored.name}, ${size(stored.size)}, stored ${when(stored.lastModified)}` : 'No file stored yet.';
            };
            paint().catch(ctx.fail);
            return [
                ctx.button('Store a file', async () => {
                    const bytes = random(512 * 1024);
                    const wanted = await digest(bytes);
                    const t0 = performance.now();
                    await LabDB.put('kv', new File([bytes], 'random.bin', { type: 'application/octet-stream' }), BLOB);
                    const wrote = performance.now() - t0;
                    await paint();
                    const here = await digest(await (await LabDB.get('kv', BLOB)).arrayBuffer());
                    if (here !== wanted) return ctx.line('The file came back changed', 'error');
                    const there = hasWorker ? await Lab.sw('storage:digest', BLOB) : null;
                    if (there && there.hash !== wanted) return ctx.line('The worker read something else', 'error');
                    ctx.prove(`a ${size(bytes.length)} file written in ${ms(wrote)}; ${there ? 'page and service worker' : 'the page'} read it back with SHA-256 ${wanted.slice(0, 12)}…`);
                }, 'primary'),
                ctx.button('Delete it', async () => { await LabDB.delete('kv', BLOB); await paint(); }),
                status
            ];
        }
    });

    // ---- OPFS: the root is shared with every tool on this origin, hence one directory of our own
    register({
        id: 'opfs',
        group: 'storage',
        title: 'Private file system',
        what: 'Real files, invisible to the user, for apps that need fast access, such as a database. Writes 32 MB, reads them back and removes them.',
        where: 'Every current browser',
        docs: 'https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system',
        support: onWeb(() => navigator.storage?.getDirectory && 'Worker' in self),
        render: ctx => {
            const status = h('p');
            const NOTE = 'last-run.json';
            const paint = async () => {
                const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('pwa-lab', { create: true });
                const file = await dir.getFileHandle(NOTE).then(handle => handle.getFile(), () => null);
                const last = file && JSON.parse(await file.text());
                status.textContent = last ? `Last run, kept in the file pwa-lab/${NOTE}: ${when(last.t)}, ${last.text}` : 'No run stored yet.';
            };
            paint().catch(ctx.fail);
            return [ctx.button('Measure 32 MB', async () => {
                const worker = new Worker('js/opfs-worker.js');
                const { result, error } = await new Promise((resolve, reject) => {
                    worker.onmessage = event => resolve(event.data);
                    worker.onerror = event => reject(new Error(event.message || 'The script js/opfs-worker.js did not load'));
                    worker.postMessage({ megabytes: 32 });
                }).finally(() => worker.terminate());
                if (error) throw new Error(error);
                if (result.wrong) return ctx.line(`${result.wrong} blocks came back changed`, 'error');
                const speed = time => `${Math.round(result.bytes / 1024 / 1024 / time * 1000)} MB/s`;
                const text = `${size(result.bytes)} written at ${speed(result.write)}, read at ${speed(result.read)}`;
                ctx.prove(`${text}, every block compared`);
                ctx.line('Reading is this fast because the system still has the file in memory.');
                const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('pwa-lab', { create: true });
                const handle = await dir.getFileHandle(NOTE, { create: true });
                if (!handle.createWritable) return;   // Safari before 26
                const file = await handle.createWritable();
                await file.write(JSON.stringify({ t: Date.now(), text }));
                await file.close();
                await paint();
            }, 'primary'), status];
        },
        reset: async () => {
            const root = await quiet(navigator.storage?.getDirectory?.());
            await quiet(root?.removeEntry('pwa-lab', { recursive: true }));
        }
    });

    // ---- quota
    register({
        id: 'storage-estimate',
        group: 'storage',
        title: 'Storage used',
        what: 'How much this site stores and how much the browser would allow. The numbers cover all tools on this site, not only PWA Lab.',
        where: 'Every current browser',
        docs: 'https://developer.mozilla.org/en-US/docs/Web/API/StorageManager/estimate',
        support: onWeb(() => navigator.storage?.estimate && 'caches' in self),
        render: ctx => [ctx.button('Store 5 MB and measure', async () => {
            const NAME = 'pwa-lab-estimate';
            const before = await navigator.storage.estimate();
            await (await caches.open(NAME)).put('size-test', new Response(random(5 * 1024 * 1024)));
            const during = await navigator.storage.estimate();
            await caches.delete(NAME);
            const after = await navigator.storage.estimate();
            ctx.line(`All tools on this site: ${size(before.usage)} before, ${size(during.usage)} with the 5 MB, ${size(after.usage)} after deleting them`);
            if (before.usageDetails) ctx.line(Object.entries(before.usageDetails).map(([kind, bytes]) => `${kind} ${size(bytes)}`).join(', '));
            if (after.usage - before.usage > 4 * 1024 * 1024) ctx.line('The browser gives the space of deleted data back later.');
            ctx.line('The limit is a rule of the browser, not the free space on the device.');
            const grown = during.usage - before.usage;
            if (grown > 4 * 1024 * 1024) ctx.prove(`usage grew by ${size(grown)} after storing 5 MB; limit for the whole site ${size(during.quota)}`);
            else ctx.line(`The browser reported a change of only ${size(Math.max(0, grown))}, it rounds or delays the number`, 'warn');
        }, 'primary')]
    });

    register({
        id: 'storage-persist',
        group: 'storage',
        title: 'Protected storage',
        what: 'Asks the browser not to delete stored data when the device runs out of space.',
        where: 'Every current browser. Chrome, Edge and Safari decide on their own, Firefox asks you.',
        docs: 'https://developer.mozilla.org/en-US/docs/Web/API/StorageManager/persist',
        support: () => navigator.storage?.persist ? 'ready' : 'no',
        render: ctx => {
            const status = h('p');
            const paint = async () => {
                const on = await navigator.storage.persisted();
                status.textContent = on ? 'Protection is on for this site.' : 'Protection is off: the browser may delete the data when space runs out.';
                return on;
            };
            paint().catch(ctx.fail);
            return [
                h('p', {}, 'This covers every tool on this site, and no page can switch it off again. You can: delete the data of the site in the browser settings.'),
                ctx.button('Protect the data of this site', async () => {
                    const before = await navigator.storage.persisted();
                    const granted = await navigator.storage.persist();
                    if (await paint() && granted) {
                        return before ? ctx.line('It was on already, so there was nothing left to ask for.', 'warn')
                            : ctx.prove('persist() was granted, persisted() changed from false to true');
                    }
                    ctx.line('The browser said no. Chrome and Edge agree once the app is installed or used often.', 'warn');
                }, 'primary'),
                status
            ];
        }
    });

    const BUCKET = 'pwa-lab-demo';
    register({
        id: 'storage-buckets',
        group: 'storage',
        title: 'Storage buckets',
        what: 'A separate box for data, with its own limit and expiry date. Deleting it touches nothing else.',
        where: 'Chrome and Edge 122',
        docs: 'https://developer.chrome.com/docs/web-platform/storage-buckets',
        support: onWeb(() => navigator.storageBuckets),
        render: ctx => [
            ctx.button('Fill a bucket', async () => {
                const limit = 20 * 1024 * 1024;
                const bucket = await navigator.storageBuckets.open(BUCKET, { quota: limit, expires: Date.now() + 864e5 });
                const cache = await bucket.caches.open('files');
                await cache.put('bucket-test', new Response(random(1024 * 1024)));
                const { quota, usage } = await bucket.estimate();
                const outside = await caches.has('files');
                const expires = await bucket.expires();
                ctx.line(`Bucket "${BUCKET}": ${size(usage)} of ${size(quota)}, expires ${when(expires)}`);
                if (quota === limit && usage > 1024 * 1024 && !outside) ctx.prove(`the bucket has its own limit of ${size(quota)} and holds ${size(usage)}, invisible to the caches outside; it expires ${when(expires)}`);
                else ctx.line('The bucket is not separate from the rest', 'warn');
            }, 'primary'),
            ctx.button('Delete it', async () => {
                await navigator.storageBuckets.delete(BUCKET);
                const left = await navigator.storageBuckets.keys();
                ctx.line(left.includes(BUCKET) ? 'It is still there' : 'Deleted');
            })
        ],
        reset: () => quiet(navigator.storageBuckets?.delete(BUCKET))
    });

    // ---- compression
    const FORMATS = ['gzip', 'deflate-raw', 'brotli'];
    const knows = format => { try { return !!new CompressionStream(format); } catch { return false; } };
    register({
        id: 'compression-streams',
        group: 'storage',
        title: 'Compression',
        what: 'Packs text before storing or sending it, without a library. The sample is the source of this page.',
        where: 'Every current browser; brotli in Firefox and Safari',
        docs: 'https://developer.mozilla.org/en-US/docs/Web/API/Compression_Streams_API',
        support: () => 'CompressionStream' in self ? 'ready' : 'no',
        render: ctx => {
            const place = h('div', { class: 'wide' });
            return [ctx.button('Pack and unpack', async () => {
                const text = document.documentElement.outerHTML;
                const input = new Blob([text]);
                const through = (blob, stream) => new Response(blob.stream().pipeThrough(stream)).blob();
                const rows = [];
                let best = null;
                for (const format of FORMATS) {
                    if (!knows(format)) {
                        rows.push([format, 'not in this browser', '', '']);
                        continue;
                    }
                    const t0 = performance.now();
                    const packed = await through(input, new CompressionStream(format));
                    const took = performance.now() - t0;
                    const same = await (await through(packed, new DecompressionStream(format))).text() === text;
                    const share = packed.size / input.size;
                    rows.push([format, size(packed.size), `${Math.round(share * 100)} %`, same ? ms(took) : 'came back changed']);
                    if (same && share < (best?.share ?? 1)) best = { format, share, size: packed.size };
                }
                place.replaceChildren(labTable(['Format', `From ${size(input.size)}`, 'Share', 'Time'], rows));
                if (best) ctx.prove(`${best.format} packed ${size(input.size)} into ${size(best.size)} (${Math.round(best.share * 100)} %), and the unpacked text was identical`);
            }, 'primary'), place];
        }
    });

    // ---- cookies: they are sent to the server, hence the path and the short life
    const COOKIE = 'pwa_lab_demo';
    const path = new URL(Lab.SCOPE).pathname;
    const setCookie = () => {
        const value = String(Math.floor(Math.random() * 9000) + 1000);
        return cookieStore.set({ name: COOKIE, value, path, expires: Date.now() + 60000, sameSite: 'strict' }).then(() => value);
    };
    const dropCookie = () => cookieStore.delete({ name: COOKIE, path });

    register({
        id: 'cookie-store',
        group: 'storage',
        title: 'Cookie Store',
        what: 'Reads and writes cookies one by one and reports changes, instead of one long string. The test cookie lasts 60 seconds, is limited to this app and is sent to its server.',
        where: 'Chrome, Edge, Firefox 140, Safari 18.4',
        docs: 'https://developer.mozilla.org/en-US/docs/Web/API/Cookie_Store_API',
        support: onWeb(() => 'cookieStore' in self),
        render: ctx => [
            ctx.button('Set a cookie', async () => {
                const change = new Promise(resolve => {
                    cookieStore.addEventListener('change', event => resolve(event.changed.find(c => c.name === COOKIE)), { once: true });
                    setTimeout(resolve, 2000);
                });
                const value = await setCookie();
                const read = await cookieStore.get(COOKIE);
                const event = await change;
                if (read?.value !== value) return ctx.line('The cookie did not arrive. Are cookies blocked?', 'warn');
                ctx.prove(`${COOKIE}=${value} was set and read back${event?.value === value ? ', and the change event reported it' : ''}`);
            }, 'primary'),
            ctx.button('Delete it', async () => {
                await dropCookie();
                ctx.line(await cookieStore.get(COOKIE) ? 'It is still there' : 'Deleted');
            })
        ],
        reset: async () => { if ('cookieStore' in self) await quiet(dropCookie()); }
    });

    register({
        id: 'cookie-change',
        group: 'storage',
        title: 'Cookie changes in the worker',
        what: 'The service worker subscribes to one cookie and is woken when it changes, for example when a login ends.',
        where: 'Chrome, Edge, Firefox 140',
        docs: 'https://developer.mozilla.org/en-US/docs/Web/API/CookieStoreManager/subscribe',
        support: onWeb(() => hasWorker && 'cookieStore' in self && 'cookies' in ServiceWorkerRegistration.prototype),
        render: ctx => [ctx.button('Subscribe and change the cookie', async () => {
            const reg = await Lab.activeRegistration();
            await reg.cookies.subscribe([{ name: COOKIE, url: Lab.SCOPE }]);
            const heard = new Promise(resolve => {
                const listen = ({ detail }) => {
                    if (detail.entry?.feature !== 'cookie-change') return;
                    removeEventListener('lab:worker', listen);
                    resolve(detail.entry.text);
                };
                addEventListener('lab:worker', listen);
                setTimeout(() => { removeEventListener('lab:worker', listen); resolve(null); }, 5000);
            });
            const value = await setCookie();
            ctx.line(`The page set ${COOKIE} to "${value}"`);
            const text = await heard;
            if (text) ctx.line(`The worker reports: ${text}`, 'success');
            else ctx.line('The worker heard nothing within 5 s', 'warn');
        }, 'primary')]
    });
})();

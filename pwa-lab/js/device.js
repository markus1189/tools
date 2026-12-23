// Group "device": system features beyond the window. Contract: docs/pwa-lab.md.
// ctx.line() also goes into the debug log and prove() into the report, so names of files, fonts and people
// only ever appear in nodes built here.
(() => {
    const { h } = Lab;
    const MDN = 'https://developer.mozilla.org/en-US/docs/Web/API/';
    const HANDHELD = !LabOS.desktop;
    const LINUX = LabOS.os === 'linux';
    const TOUCH = navigator.maxTouchPoints > 0 && !LINUX;
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
    const random = n => crypto.getRandomValues(new Uint8Array(n));
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

    Lab.css(`
        .d-shown:empty, .d-log:empty { display: none; }
        .d-note { font-family: var(--mono); font-size: .85rem; }
        .d-swatch { width: 44px; height: 44px; border-radius: 10px; border: 1px solid var(--border); }
        .d-drop { border: 2px dashed var(--border); border-radius: 12px; padding: 28px 16px; text-align: center; color: var(--muted); flex-basis: 100%; }
        .d-drop.over { border-color: var(--accent); color: var(--text); }
        .d-level { position: relative; width: 140px; height: 140px; border-radius: 50%; border: 1px solid var(--border); background: var(--raised); }
        .d-level i { position: absolute; left: 50%; top: 50%; width: 28px; height: 28px; margin: -14px; border-radius: 50%; background: var(--accent); }
        .d-sample { font-size: 1.5rem; line-height: 1.3; overflow-wrap: anywhere; }
        .d-above-keys { position: fixed; left: 0; right: 0; bottom: env(keyboard-inset-height, 0px); background: var(--accent); color: #1a0a00; padding: 10px 16px; text-align: center; z-index: 9; }
        .d-log { list-style: none; padding: 0; flex-basis: 100%; font: .82rem/1.5 var(--mono); overflow-wrap: anywhere; }
        .demo canvas.d-code { background: #fff; border-radius: 0; }
        .d-pressure { display: flex; align-items: flex-end; gap: 3px; height: 60px; flex-basis: 100%; border-bottom: 1px solid var(--border); }
        .d-pressure i { flex: 0 1 12px; background: var(--ok); }
        .d-pressure [data-level='2'] { background: #eab308; } .d-pressure [data-level='3'], .d-pressure [data-level='4'] { background: var(--bad); }
    `);

    // ---- helpers
    const statuses = new Map();

    async function permission(name) {
        try {
            if (!statuses.has(name)) {
                const status = await navigator.permissions.query({ name });
                status.onchange = () => Lab.refreshAll();
                statuses.set(name, status);
            }
            return statuses.get(name).state;
        } catch { return null; }
    }

    const unlessDenied = async (name, what) => await permission(name) === 'denied'
        ? ['blocked', `${what} is denied for ${location.host || 'this page'}. The site settings can undo that.`] : 'ready';

    const running = new Map();
    const halt = id => running.get(id)?.();

    // One button that starts a demo and stops it again. start(end) returns the cleanup; it calls end() if the demo
    // finishes by itself. halt(id) ends it from outside, for the row's stop().
    function runner(ctx, id, label, start, stopLabel = 'Stop') {
        let wanted = false;
        let cleanup = null;
        const end = () => {
            wanted = false;
            cleanup?.();
            cleanup = null;
            button.textContent = label;
        };
        const button = ctx.button(label, async () => {
            if (cleanup) return end();
            wanted = true;
            const release = await start(end);
            // The row can be closed while a permission prompt is open.
            if (!wanted) return release();
            cleanup = release;
            button.textContent = stopLabel;
        }, 'primary');
        running.set(id, end);
        return button;
    }

    function picture(text, width = 320, height = 160) {
        const canvas = h('canvas', { width, height });
        const g = canvas.getContext('2d');
        g.fillStyle = '#f97316';
        g.fillRect(0, 0, width, height);
        g.fillStyle = '#1a0a00';
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.font = `600 ${Math.round(width / 9)}px system-ui, sans-serif`;
        g.fillText(text, width / 2, height / 2, width * .9);
        return canvas;
    }

    // ---- web share
    Lab.register({
        id: 'web-share',
        group: 'device',
        title: 'Share to other apps',
        what: 'Opens the system’s share sheet with a text or with a file made on the spot. To receive shares, see “Launch”.',
        where: 'Android, iOS, macOS, Windows, ChromeOS; not desktop Linux.',
        docs: `${MDN}Navigator/share`,
        support: () => 'share' in navigator ? 'ready' : 'no',
        render: ctx => {
            if (!('share' in navigator)) return [];
            return [
                ctx.button('Share a text', async () => {
                    await navigator.share({ title: 'PWA Lab', text: 'Every app feature the web platform offers, as something you can run.', url: Lab.SCOPE });
                    ctx.prove('Text and link handed to the app chosen in the share sheet');
                }, 'primary'),
                ctx.button('Share my report as a file', async () => {
                    const file = new File([Lab.report()], 'pwa-lab-report.txt', { type: 'text/plain' });
                    if (!navigator.canShare?.({ files: [file] })) return ctx.line('This browser shares text, but no files.', 'warn');
                    await navigator.share({ files: [file], title: 'PWA Lab report' });
                    ctx.prove(`Text file of ${file.size} bytes handed to the app chosen in the share sheet`);
                })
            ];
        }
    });

    // ---- file system access
    const FILE_KEY = 'device-file';
    const TEXT_FILES = [{ description: 'Text', accept: { 'text/plain': ['.txt', '.md', '.csv', '.log'] } }];

    function decode(buffer) {
        try {
            return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer);
        } catch {
            throw new Error('This file is not UTF-8 text. Saving it from here would damage it.');
        }
    }

    // A textarea turns every line end into \n, so the original one and the byte order mark are kept aside.
    const pack = ({ text, bom, eol }) => bom + text.replaceAll('\n', eol);

    function unpack(content) {
        const bom = content.startsWith('\uFEFF') ? '\uFEFF' : '';
        const field = h('textarea');
        field.value = content.slice(bom.length);
        const unpacked = { text: field.value, bom, eol: content.includes('\r\n') ? '\r\n' : '\n' };
        if (pack(unpacked) !== content) throw new Error('This file mixes different line ends. Saving it from here would change them all.');
        return unpacked;
    }

    Lab.register({
        id: 'file-system-access',
        group: 'device',
        title: 'Open and save files in place',
        what: 'Opens a text file from your disk, saves back into the same file, and still knows it after a reload.',
        where: 'Chrome and Edge on desktop and Android.',
        docs: `${MDN}Window/showOpenFilePicker`,
        support: () => 'showOpenFilePicker' in window ? 'ready' : 'no',
        render: ctx => {
            if (!('showOpenFilePicker' in window)) return [];
            const note = h('p', { class: 'd-note' }, 'No file open');
            const text = h('textarea', { rows: 6, 'aria-label': 'File content', placeholder: 'Open a file, or write something and save it as a new one.' });
            let current = null;

            const adopt = async (handle, file, content) => {
                note.textContent = `${file.name}, ${file.size} bytes`;
                current = { ...content, handle, size: file.size, modified: file.lastModified };
                reopen.hidden = true;
                await LabDB.put('kv', handle, FILE_KEY);
            };
            const load = async handle => {
                const file = await handle.getFile();
                if (file.size > 1e6) throw new Error('This demo opens files up to 1 MB.');
                const content = unpack(decode(await file.arrayBuffer()));
                text.value = content.text;
                await adopt(handle, file, content);
                return file;
            };
            const write = async (handle, { bom, eol }) => {
                const content = { text: text.value, bom, eol };
                const wanted = pack(content);
                const stream = await handle.createWritable();
                try {
                    await stream.write(wanted);
                    await stream.close();
                } catch (err) {
                    await stream.abort().catch(() => {});
                    throw err;
                }
                const file = await handle.getFile();
                if (decode(await file.arrayBuffer()) !== wanted) throw new Error('The file on disk differs from what was written.');
                await adopt(handle, file, content);
                ctx.prove(`${file.size} bytes written into the file and read back from disk`);
            };
            const save = async () => {
                if (!current) return ctx.line('Open a file first, or use “Save as”.', 'warn');
                if (text.value === current.text) return ctx.line('Nothing changed, so nothing was written.', 'warn');
                const { handle, size, modified } = current;
                if (await handle.requestPermission({ mode: 'readwrite' }) !== 'granted') return ctx.line('Writing was not allowed.', 'warn');
                const onDisk = await handle.getFile();
                if (onDisk.lastModified !== modified || onDisk.size !== size) {
                    return ctx.line('Another program changed the file since you opened it, so nothing was written. Open it again, or use “Save as”.', 'warn');
                }
                await write(handle, current);
            };

            const reopen = ctx.button('Reopen the last file', async () => {
                const stored = reopen.handle;
                if (await stored.requestPermission({ mode: 'readwrite' }) !== 'granted') return ctx.line('Access was not granted.', 'warn');
                const file = await load(stored);
                ctx.prove(`File from an earlier visit reopened without a picker, ${file.size} bytes`);
            });
            reopen.hidden = true;
            LabDB.get('kv', FILE_KEY).then(stored => {
                reopen.handle = stored;
                reopen.hidden = !stored || !!current;
            }).catch(() => {});

            return [
                reopen,
                ctx.button('Open a file', async () => {
                    const [handle] = await showOpenFilePicker({ types: TEXT_FILES });
                    await load(handle);
                    ctx.line('Opened. Change the text and save it.');
                }, 'primary'),
                note, text,
                ctx.button('Save', save),
                ctx.button('Save as', async () => {
                    const handle = await showSaveFilePicker({ suggestedName: 'pwa-lab.txt', types: TEXT_FILES });
                    await write(handle, current ?? { bom: '', eol: '\n' });
                })
            ];
        }
    });

    // ---- file system observer
    const OPFS_DIR = 'pwa-lab-observer';

    Lab.register({
        id: 'file-system-observer',
        group: 'device',
        title: 'Watch a folder',
        what: 'The browser reports every change in a folder, also those made by other programs.',
        where: 'Chrome and Edge on desktop.',
        docs: `${MDN}FileSystemObserver`,
        support: () => 'FileSystemObserver' in window ? 'ready' : 'no',
        stop: () => halt('file-system-observer'),
        render: ctx => {
            if (!('FileSystemObserver' in window)) return [];
            const list = h('ul', { class: 'd-log' });
            const watch = async (folder, onChange) => {
                const counts = {};
                const observer = new FileSystemObserver(records => {
                    for (const { type, relativePathComponents: path } of records) {
                        counts[type] = (counts[type] ?? 0) + 1;
                        list.prepend(h('li', {}, `${type} ${path?.join('/') ?? ''}`));
                        while (list.childElementCount > 6) list.lastChild.remove();
                    }
                    onChange(Object.entries(counts).map(([type, n]) => `${n} × ${type}`).join(', '));
                });
                await observer.observe(folder, { recursive: true });
                return observer;
            };
            return [
                'showDirectoryPicker' in window && runner(ctx, 'file-system-observer', 'Watch a folder of mine', async () => {
                    const folder = await showDirectoryPicker();
                    list.replaceChildren();
                    let proven = false;
                    const observer = await watch(folder, summary => {
                        if (!proven) ctx.prove(`Change in your folder reported: ${summary}`);
                        proven = true;
                    });
                    ctx.line('Watching. Create, change or delete a file in that folder.');
                    return () => observer.disconnect();
                }, 'Stop watching'),
                ctx.button('Try it in private storage', async () => {
                    const root = await navigator.storage.getDirectory();
                    const folder = await root.getDirectoryHandle(OPFS_DIR, { create: true });
                    list.replaceChildren();
                    let summary = '';
                    const observer = await watch(folder, s => { summary = s; });
                    try {
                        const file = await folder.getFileHandle('note.txt', { create: true });
                        const stream = await file.createWritable();
                        await stream.write('hello');
                        await stream.close();
                        await folder.removeEntry('note.txt');
                        await pause(1000);
                    } finally {
                        observer.disconnect();
                        await root.removeEntry(OPFS_DIR, { recursive: true });
                    }
                    if (summary) ctx.prove(`Private folder: ${summary}`);
                    else ctx.line('The observer reported nothing.', 'warn');
                }),
                list
            ].filter(Boolean);
        }
    });

    // ---- drop with handle
    Lab.register({
        id: 'drop-handle',
        group: 'device',
        title: 'Drop a file, keep the link to it',
        what: 'A dropped file or folder arrives as a handle, so the app could save back into it, not just read a copy.',
        where: 'Chrome and Edge, with a mouse or a file manager beside the browser.',
        docs: `${MDN}DataTransferItem/getAsFileSystemHandle`,
        support: () => 'getAsFileSystemHandle' in (globalThis.DataTransferItem?.prototype ?? {}) ? 'ready' : 'no',
        render: ctx => {
            if (!('getAsFileSystemHandle' in (globalThis.DataTransferItem?.prototype ?? {}))) return [];
            const zone = h('div', {
                class: 'd-drop',
                ondragover: e => { e.preventDefault(); zone.classList.add('over'); },
                ondragleave: () => zone.classList.remove('over'),
                ondrop: async e => {
                    e.preventDefault();
                    zone.classList.remove('over');
                    // The item list is emptied as soon as this handler returns, so ask for all handles before the first await.
                    const asked = [...e.dataTransfer.items].filter(i => i.kind === 'file').map(i => i.getAsFileSystemHandle());
                    try {
                        const handles = (await Promise.all(asked)).filter(Boolean);
                        if (!handles.length) return ctx.line('That was not a file.', 'warn');
                        zone.textContent = handles.map(x => x.name).join(', ');
                        const files = handles.filter(x => x.kind === 'file');
                        const sizes = await Promise.all(files.map(async x => (await x.getFile()).size));
                        ctx.prove(`${plural(files.length, 'file handle')} (${sizes.reduce((a, b) => a + b, 0)} bytes) and ${plural(handles.length - files.length, 'folder handle')} dropped`);
                    } catch (err) { ctx.fail(err); }
                }
            }, 'Drop a file or folder here');
            return zone;
        }
    });

    // ---- clipboard
    Lab.register({
        id: 'clipboard',
        group: 'device',
        title: 'Clipboard with pictures',
        what: 'Copies text and a PNG, and reads the clipboard back to check what is really in there.',
        where: 'All current browsers; each asks before a page may read.',
        docs: `${MDN}Clipboard_API`,
        support: async () => {
            if (!('write' in (navigator.clipboard ?? {})) || !('ClipboardItem' in window)) return 'no';
            return await permission('clipboard-read') === 'denied'
                ? ['ready', 'Reading is denied in the site settings, so only copying works.'] : 'ready';
        },
        render: ctx => {
            if (!('write' in (navigator.clipboard ?? {})) || !('ClipboardItem' in window)) return [];
            const shown = h('div', { class: 'wide d-shown' });
            let written = null;
            return [
                ctx.button('Copy a text', async () => {
                    written = `PWA Lab wrote this at ${new Date().toLocaleTimeString()}`;
                    await navigator.clipboard.writeText(written);
                    ctx.line('Text copied. Paste it somewhere, or read it back here.');
                }, 'primary'),
                ctx.button('Copy a picture', async () => {
                    const canvas = picture('PWA Lab');
                    // Safari wants write() inside the click, so the picture goes in as a promise.
                    await navigator.clipboard.write([new ClipboardItem({ 'image/png': new Promise(resolve => canvas.toBlob(resolve, 'image/png')) })]);
                    written = `${canvas.width} × ${canvas.height}`;
                    ctx.line('Picture copied. Paste it into a chat or an image editor, or read it back here.');
                }),
                ctx.button('Read it back', async () => {
                    const items = await navigator.clipboard.read();
                    const types = items.flatMap(i => i.types);
                    const image = items.find(i => i.types.includes('image/png'));
                    const plain = items.find(i => i.types.includes('text/plain'));
                    if (image) {
                        const blob = await image.getType('image/png');
                        const url = URL.createObjectURL(blob);
                        const img = h('img', { src: url, alt: 'Picture from the clipboard' });
                        await img.decode();
                        URL.revokeObjectURL(url);
                        shown.replaceChildren(img);
                        const size = `${img.naturalWidth} × ${img.naturalHeight}`;
                        ctx.prove(`${size === written ? 'Own picture' : 'Picture'} read back, ${size} px, ${blob.size} bytes`);
                    } else if (plain) {
                        const text = await (await plain.getType('text/plain')).text();
                        shown.replaceChildren(h('pre', {}, text.slice(0, 2000)));
                        ctx.prove(text === written ? `Own text read back, ${text.length} characters` : `Foreign clipboard content read: ${types.join(', ')}`);
                    } else ctx.line(types.length ? `The clipboard holds ${types.join(', ')}.` : 'The clipboard is empty.', 'warn');
                }),
                shown
            ];
        }
    });

    // ---- wake lock
    Lab.register({
        id: 'wake-lock',
        group: 'device',
        title: 'Keep the screen on',
        what: 'The display does not dim while the lock is held. The system takes the lock away when you leave the page; this demo takes it again when you come back.',
        where: 'All current browsers; an iOS Home Screen app needs iOS 18.4.',
        docs: `${MDN}Screen_Wake_Lock_API`,
        support: () => 'wakeLock' in navigator ? unlessDenied('screen-wake-lock', 'Keeping the screen on') : 'no',
        render: ctx => {
            if (!('wakeLock' in navigator)) return [];
            const state = h('p', { class: 'd-note' }, 'No lock held');
            return [
                runner(ctx, 'wake-lock', 'Keep the screen on', async () => {
                    let active = true;
                    let again = 0;
                    let lock;
                    const acquire = async () => {
                        lock = await navigator.wakeLock.request('screen');
                        if (!active) return lock.release();
                        state.textContent = 'Lock held. The screen should not dim now.';
                        lock.addEventListener('release', () => { if (active) state.textContent = 'The system took the lock away.'; });
                    };
                    await acquire();
                    const since = Date.now();
                    const onVisible = async () => {
                        if (document.visibilityState !== 'visible' || !lock.released) return;
                        try {
                            await acquire();
                            if (active) ctx.prove(`Lock lost while the page was hidden and taken again (${++again}×)`);
                        } catch (err) { ctx.fail(err); }
                    };
                    document.addEventListener('visibilitychange', onVisible);
                    return () => {
                        active = false;
                        document.removeEventListener('visibilitychange', onVisible);
                        state.textContent = 'No lock held';
                        if (lock.released) return ctx.line('The lock was already gone.', 'warn');
                        lock.release();
                        ctx.prove(`Lock held until released by you after ${Math.round((Date.now() - since) / 1000)} s${again ? `, taken again ${again}×` : ''}`);
                    };
                }, 'Let it sleep again'),
                state
            ];
        }
    });

    // ---- media session
    const TRACKS = [
        { title: 'Rising fifths', notes: [220, 330, 440, 330] },
        { title: 'Minor walk', notes: [196, 233, 294, 233, 175, 220] }
    ];

    // Chrome gives audio shorter than 5 s no media controls.
    function melody(notes, seconds = 24, rate = 16000) {
        const samples = seconds * rate;
        const view = new DataView(new ArrayBuffer(44 + samples * 2));
        const ascii = (at, s) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
        ascii(0, 'RIFF');
        view.setUint32(4, 36 + samples * 2, true);
        ascii(8, 'WAVEfmt ');
        view.setUint32(16, 16, true);
        view.setUint16(20, 1, true);
        view.setUint16(22, 1, true);
        view.setUint32(24, rate, true);
        view.setUint32(28, rate * 2, true);
        view.setUint16(32, 2, true);
        view.setUint16(34, 16, true);
        ascii(36, 'data');
        view.setUint32(40, samples * 2, true);
        const beat = rate / 2;
        for (let i = 0; i < samples; i++) {
            const at = i % beat;
            const note = notes[Math.floor(i / beat) % notes.length];
            const loudness = Math.min(1, at / 200) * Math.exp(-4 * at / beat);
            view.setInt16(44 + i * 2, 6000 * loudness * Math.sin(2 * Math.PI * note * at / rate), true);
        }
        return new Blob([view.buffer], { type: 'audio/wav' });
    }

    Lab.register({
        id: 'media-session',
        group: 'device',
        title: 'Media keys and lock screen player',
        what: 'Plays a quiet tune made in the browser and appears as a player in the system: title, picture, pause, next track. It counts once a command from outside the page arrives.',
        where: 'All current browsers.',
        docs: `${MDN}Media_Session_API`,
        support: () => 'mediaSession' in navigator && 'MediaMetadata' in window ? 'ready' : 'no',
        stop: () => halt('media-session'),
        render: ctx => {
            if (!('mediaSession' in navigator && 'MediaMetadata' in window)) return [];
            const session = navigator.mediaSession;
            const state = h('p', { class: 'd-note' }, 'Silent');
            return [
                runner(ctx, 'media-session', 'Play', async end => {
                    const audio = new Audio();
                    audio.loop = true;
                    const urls = TRACKS.map(track => URL.createObjectURL(melody(track.notes)));
                    let current = 0;
                    const update = () => {
                        session.playbackState = audio.paused ? 'paused' : 'playing';
                        state.textContent = `${audio.paused ? 'Paused' : 'Playing'}: ${TRACKS[current].title}, ${Math.round(audio.currentTime)} of ${Math.round(audio.duration || 0)} s`;
                        if (Number.isFinite(audio.duration)) {
                            session.setPositionState?.({ duration: audio.duration, position: Math.min(audio.currentTime, audio.duration), playbackRate: 1 });
                        }
                    };
                    const load = index => {
                        current = (index + TRACKS.length) % TRACKS.length;
                        audio.src = urls[current];
                        session.metadata = new MediaMetadata({
                            title: TRACKS[current].title, artist: 'PWA Lab', album: 'Made in this browser',
                            artwork: [{ src: picture(`${current + 1}`, 256, 256).toDataURL(), sizes: '256x256', type: 'image/png' }]
                        });
                        return audio.play();
                    };
                    const seek = to => { audio.currentTime = Math.max(0, Math.min(to, audio.duration - .1)); };
                    const actions = {
                        play: () => audio.play(),
                        pause: () => audio.pause(),
                        previoustrack: () => load(current - 1),
                        nexttrack: () => load(current + 1),
                        seekbackward: d => seek(audio.currentTime - (d.seekOffset ?? 5)),
                        seekforward: d => seek(audio.currentTime + (d.seekOffset ?? 5)),
                        seekto: d => seek(d.seekTime),
                        stop: () => end()
                    };
                    const listen = on => {
                        for (const [name, run] of Object.entries(actions)) {
                            // Browsers throw for actions they do not know.
                            try {
                                session.setActionHandler(name, on ? details => {
                                    run(details);
                                    ctx.prove(`“${name}” received from the system’s media controls`);
                                } : null);
                            } catch {}
                        }
                    };
                    const cleanup = () => {
                        audio.pause();
                        audio.removeAttribute('src');
                        audio.load();
                        for (const name of ['play', 'pause', 'timeupdate']) audio.removeEventListener(name, update);
                        urls.forEach(url => URL.revokeObjectURL(url));
                        listen(false);
                        session.metadata = null;
                        session.playbackState = 'none';
                        state.textContent = 'Silent';
                    };
                    for (const name of ['play', 'pause', 'timeupdate']) audio.addEventListener(name, update);
                    listen(true);
                    try { await load(0); } catch (err) { cleanup(); throw err; }
                    ctx.line('Playing. Use the media keys, the lock screen or the media button of the browser.');
                    return cleanup;
                }),
                state
            ];
        }
    });

    // ---- contact picker
    Lab.register({
        id: 'contact-picker',
        group: 'device',
        title: 'Contact picker',
        what: 'You choose contacts in the system’s own dialog, and the page sees only those. PWA Lab counts them and keeps nothing.',
        where: 'Chrome and Edge on Android.',
        docs: `${MDN}Contact_Picker_API`,
        support: () => 'select' in (navigator.contacts ?? {}) ? 'ready' : 'no',
        render: ctx => !('select' in (navigator.contacts ?? {})) ? [] : ctx.button('Choose contacts', async () => {
            const picked = await navigator.contacts.select(['name', 'tel'], { multiple: true });
            if (!picked.length) return ctx.line('Nobody chosen', 'warn');
            ctx.prove(`${plural(picked.length, 'contact')} picked, ${picked.filter(c => c.tel?.length).length} with a phone number`);
        }, 'primary')
    });

    // ---- eyedropper
    Lab.register({
        id: 'eyedropper',
        group: 'device',
        title: 'Colour from anywhere on the screen',
        what: 'The pointer becomes a magnifier and picks a colour, also outside the browser window. Esc cancels.',
        where: 'Chrome and Edge on desktop; Chrome on Android 17.',
        docs: `${MDN}EyeDropper_API`,
        support: () => !('EyeDropper' in window) ? 'no'
            : LINUX ? ['ready', 'On Linux this needs X11. Under Wayland the browser gives up at once, and the page can’t tell the two apart beforehand.'] : 'ready',
        render: ctx => {
            if (!('EyeDropper' in window)) return [];
            const swatch = h('span', { class: 'd-swatch' });
            return [
                ctx.button('Pick a colour', async () => {
                    const start = performance.now();
                    try {
                        const { sRGBHex } = await new EyeDropper().open();
                        swatch.style.background = sRGBHex;
                        ctx.prove(`Picked ${sRGBHex}`);
                    } catch (err) {
                        if (err.name !== 'AbortError' || performance.now() - start > 250) throw err;
                        ctx.line('The browser gave up at once, as it does under Wayland.', 'warn');
                    }
                }, 'primary'),
                swatch
            ];
        }
    });

    // ---- idle detection
    Lab.register({
        id: 'idle-detection',
        group: 'device',
        title: 'Idle detection',
        what: 'Tells the app when you have not touched the device for a minute or have locked the screen, as a chat needs for its “away”.',
        where: 'Chrome and Edge; asks for permission.',
        docs: `${MDN}Idle_Detection_API`,
        support: () => 'IdleDetector' in window ? unlessDenied('idle-detection', 'Knowing when you are away') : 'no',
        stop: () => halt('idle-detection'),
        render: ctx => {
            if (!('IdleDetector' in window)) return [];
            const state = h('p', { class: 'd-note' }, 'Not watching');
            return [
                runner(ctx, 'idle-detection', 'Start watching', async () => {
                    if (await IdleDetector.requestPermission() !== 'granted') throw new Error('Permission was not granted');
                    const detector = new IdleDetector();
                    const stop = new AbortController();
                    const show = () => { state.textContent = `You: ${detector.userState}, screen: ${detector.screenState}`; };
                    detector.addEventListener('change', () => {
                        show();
                        if (detector.userState === 'idle' || detector.screenState === 'locked') {
                            ctx.prove(`Change reported: user ${detector.userState}, screen ${detector.screenState}`);
                        }
                    });
                    await detector.start({ threshold: 60000, signal: stop.signal });
                    show();
                    ctx.line('Leave mouse and keyboard alone for a minute, or lock the screen and come back.');
                    return () => {
                        stop.abort();
                        state.textContent = 'Not watching';
                    };
                }, 'Stop watching'),
                state
            ];
        }
    });

    // ---- local fonts
    Lab.register({
        id: 'local-fonts',
        group: 'device',
        title: 'Installed fonts',
        what: 'Lists the fonts on this computer, so a design app can offer them like a desktop program does.',
        where: 'Chrome and Edge on desktop; asks for permission.',
        docs: `${MDN}Local_Font_Access_API`,
        support: () => 'queryLocalFonts' in window ? unlessDenied('local-fonts', 'Access to installed fonts') : 'no',
        render: ctx => {
            if (!('queryLocalFonts' in window)) return [];
            const sample = h('p', { class: 'd-sample', hidden: true }, 'Sphinx of black quartz, judge my vow');
            const choice = h('select', {
                hidden: true, 'aria-label': 'Font', style: 'max-width: 100%',
                onchange: () => { sample.style.fontFamily = JSON.stringify(choice.value); }
            });
            return [
                ctx.button('List my fonts', async () => {
                    const fonts = await queryLocalFonts();
                    if (!fonts.length) return ctx.line('The browser returned no fonts, usually because access was not granted.', 'warn');
                    const families = [...new Set(fonts.map(f => f.family))].sort();
                    choice.replaceChildren(...families.map(f => h('option', {}, f)));
                    choice.hidden = sample.hidden = false;
                    sample.style.fontFamily = JSON.stringify(choice.value);
                    ctx.prove(`${plural(fonts.length, 'font')} in ${families.length} families found`);
                }, 'primary'),
                choice, sample
            ];
        }
    });

    // ---- vibration
    Lab.register({
        id: 'vibration',
        group: 'device',
        title: 'Vibration',
        what: 'Buzzes in a pattern the page chooses.',
        where: 'Chrome and Edge on Android.',
        docs: `${MDN}Navigator/vibrate`,
        support: () => {
            if (!('vibrate' in navigator)) return 'no';
            if (LabOS.browser === 'firefox') return ['no', 'Firefox accepts the call and does nothing.'];
            return HANDHELD ? 'ready' : ['no', 'The browser accepts the call, but a computer has nothing that vibrates.'];
        },
        render: ctx => {
            if (!('vibrate' in navigator)) return [];
            const buzz = (label, pattern, question, evidence, kind) => ctx.button(label, () => {
                if (!navigator.vibrate(pattern)) return ctx.line('The browser refused.', 'warn');
                ctx.confirm(question, evidence);
            }, kind);
            return [
                buzz('Three short', [120, 120, 120, 120, 120], 'Did it buzz three times?', 'Three short buzzes', 'primary'),
                buzz('One long', [3000], 'Did it buzz?', 'One long buzz'),
                ctx.button('Stop', () => { navigator.vibrate(0); })
            ];
        }
    });

    // ---- compute pressure
    const LEVELS = ['nominal', 'fair', 'serious', 'critical'];

    Lab.register({
        id: 'compute-pressure',
        group: 'device',
        title: 'Processor load',
        what: 'Reports how hard the processor is working, so an app can cut back before the device gets hot. “Add load” keeps it busy for ten seconds.',
        where: 'Chrome and Edge on desktop.',
        docs: `${MDN}Compute_Pressure_API`,
        support: () => globalThis.PressureObserver?.knownSources?.includes('cpu') ? 'ready' : 'no',
        stop: () => halt('compute-pressure'),
        render: ctx => {
            if (!globalThis.PressureObserver?.knownSources?.includes('cpu')) return [];
            const state = h('p', { class: 'd-note' }, 'Not measuring');
            const chart = h('div', { class: 'd-pressure', hidden: true, 'aria-hidden': 'true' });
            let burners = [];
            let burnTimer;
            const cool = () => {
                clearTimeout(burnTimer);
                burners.forEach(w => w.terminate());
                burners = [];
            };
            const load = ctx.button('Add load', () => {
                cool();
                const url = URL.createObjectURL(new Blob(['for (;;);'], { type: 'text/javascript' }));
                burners = Array.from({ length: navigator.hardwareConcurrency || 4 }, () => new Worker(url));
                burnTimer = setTimeout(cool, 10000);
                ctx.line(`${burners.length} threads busy for 10 s`);
            });
            load.hidden = true;
            return [
                runner(ctx, 'compute-pressure', 'Measure', async () => {
                    const seen = [];
                    const observer = new PressureObserver(records => {
                        for (const record of records) {
                            const level = LEVELS.indexOf(record.state) + 1;
                            state.textContent = `Processor: ${record.state}`;
                            chart.append(h('i', { style: `height: ${level * 25}%`, dataset: { level } }));
                            while (chart.childElementCount > 40) chart.firstChild.remove();
                            if (seen.at(-1) === record.state) continue;
                            seen.push(record.state);
                            ctx.prove(`Processor load reported: ${seen.slice(-4).join(', then ')}`);
                        }
                    });
                    await observer.observe('cpu', { sampleInterval: 1000 });
                    chart.hidden = load.hidden = false;
                    return () => {
                        observer.disconnect();
                        cool();
                        load.hidden = true;
                        state.textContent = 'Not measuring';
                    };
                }),
                load, state, chart
            ];
        }
    });

    // ---- virtual keyboard
    Lab.register({
        id: 'virtual-keyboard',
        group: 'device',
        title: 'Layout around the on-screen keyboard',
        what: 'The keyboard slides over the page instead of shrinking it, and the page learns how much is covered. Tap the field: the orange bar stays right above the keys.',
        where: 'Chrome and Edge with an on-screen keyboard, mainly Android.',
        docs: `${MDN}VirtualKeyboard_API`,
        support: () => !('virtualKeyboard' in navigator) ? 'no'
            : TOUCH ? 'ready' : ['no', 'No on-screen keyboard reports to the browser on this device.'],
        render: ctx => {
            const keyboard = navigator.virtualKeyboard;
            if (!keyboard) return [];
            const bar = h('div', { class: 'd-above-keys', hidden: true });
            let before = 0;
            const show = () => {
                const { width, height } = keyboard.boundingRect;
                bar.textContent = height ? `Keyboard covers ${Math.round(height)} px` : 'No on-screen keyboard';
                if (height) ctx.prove(`Keyboard covers ${Math.round(width)} × ${Math.round(height)} px, page height ${before} px before and ${innerHeight} px now`);
            };
            return [
                h('input', {
                    type: 'text', placeholder: 'Tap here', 'aria-label': 'Field that opens the keyboard',
                    onfocus: () => {
                        before = innerHeight;
                        keyboard.overlaysContent = true;
                        keyboard.addEventListener('geometrychange', show);
                        show();
                        bar.hidden = false;
                    },
                    onblur: () => {
                        keyboard.removeEventListener('geometrychange', show);
                        keyboard.overlaysContent = false;
                        bar.hidden = true;
                    }
                }),
                bar
            ];
        }
    });

    // ---- device posture
    const segments = () => window.viewport?.segments?.length ?? 1;
    const folded = () => navigator.devicePosture.type === 'folded' || segments() > 1;

    Lab.register({
        id: 'device-posture',
        group: 'device',
        title: 'Foldable devices',
        what: 'The page knows whether the device is half folded and into how many parts the fold divides the window.',
        where: 'Chrome and Edge on foldables.',
        docs: `${MDN}Device_Posture_API`,
        support: () => {
            if (!('devicePosture' in navigator)) return 'no';
            if (folded()) return ['ready', 'The device is folded already. Unfold it to exercise this.'];
            return TOUCH ? ['manual', 'Fold the device half way. One without a hinge always reports “continuous”.']
                : ['no', 'This device reports one flat surface.'];
        },
        init: ctx => navigator.devicePosture?.addEventListener('change', () => ctx.refresh()),
        render: ctx => {
            if (!('devicePosture' in navigator)) return [];
            const state = h('p', { class: 'd-note' });
            let last = null;
            const show = () => {
                const now = `${navigator.devicePosture.type}, window in ${plural(segments(), 'part')}`;
                state.textContent = `Posture: ${now}`;
                if (last && now !== last) ctx.prove(`Posture changed from ${last} to ${now}`);
                last = now;
            };
            navigator.devicePosture.addEventListener('change', show);
            matchMedia('(horizontal-viewport-segments: 2)').addEventListener('change', show);
            matchMedia('(vertical-viewport-segments: 2)').addEventListener('change', show);
            show();
            return state;
        }
    });

    // ---- barcode detection
    const EAN_LEFT = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
    const EAN_PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

    // Numbers from 20 to 29 are reserved for use inside shops, so this never is a real product.
    function randomEan() {
        const digits = [2, 0, ...random(10)].map(n => n % 10);
        const sum = digits.reduce((a, d, i) => a + d * (i % 2 ? 3 : 1), 0);
        return [...digits, (10 - sum % 10) % 10].join('');
    }

    function eanModules(code) {
        const digits = [...code].map(Number);
        const invert = bits => [...bits].map(b => b === '1' ? '0' : '1').join('');
        const reverse = bits => [...bits].reverse().join('');
        const left = digits.slice(1, 7).map((d, i) => EAN_PARITY[digits[0]][i] === 'L' ? EAN_LEFT[d] : reverse(invert(EAN_LEFT[d])));
        const right = digits.slice(7).map(d => invert(EAN_LEFT[d]));
        return `101${left.join('')}01010${right.join('')}101`;
    }

    function drawEan(canvas, code) {
        const module = 3;
        const quiet = 12;
        const bits = eanModules(code);
        canvas.width = (bits.length + 2 * quiet) * module;
        canvas.height = 140;
        const g = canvas.getContext('2d');
        g.fillStyle = '#fff';
        g.fillRect(0, 0, canvas.width, canvas.height);
        g.fillStyle = '#000';
        [...bits].forEach((bit, i) => { if (bit === '1') g.fillRect((quiet + i) * module, 10, module, 100); });
        g.font = '18px monospace';
        g.textAlign = 'center';
        g.fillText(code, canvas.width / 2, 132);
    }

    Lab.register({
        id: 'barcode-detection',
        group: 'device',
        title: 'Barcode reader',
        what: 'The page draws a random EAN-13 barcode and lets the browser’s built-in detector read it from the picture.',
        where: 'Chrome and Edge on Android, macOS and ChromeOS.',
        docs: `${MDN}Barcode_Detection_API`,
        support: async () => {
            if (!('BarcodeDetector' in window)) return 'no';
            return (await BarcodeDetector.getSupportedFormats()).includes('ean_13') ? 'ready'
                : ['no', 'The detector exists, but this system gives it nothing to detect EAN-13 with.'];
        },
        render: ctx => {
            if (!('BarcodeDetector' in window)) return [];
            const canvas = h('canvas', { class: 'd-code', role: 'img', 'aria-label': 'EAN-13 barcode' });
            let code;
            const renew = () => drawEan(canvas, code = randomEan());
            renew();
            return [
                canvas,
                ctx.button('Read it', async () => {
                    const start = performance.now();
                    const found = await new BarcodeDetector({ formats: ['ean_13'] }).detect(canvas);
                    if (found.some(f => f.rawValue === code)) ctx.prove(`Read ${code} from the picture in ${Math.round(performance.now() - start)} ms`);
                    else ctx.line(found.length ? `Read ${found[0].rawValue}, but the picture says ${code}.` : 'Nothing found in the picture.', 'error');
                }, 'primary'),
                ctx.button('Draw another one', renew)
            ];
        }
    });

    // ---- geolocation
    Lab.register({
        id: 'geolocation',
        group: 'device',
        title: 'Location',
        what: 'Asks where the device is and shows how accurate the answer is. The coordinates are neither shown nor stored.',
        where: 'All browsers; asks for permission.',
        docs: `${MDN}Geolocation_API`,
        support: () => 'geolocation' in navigator ? unlessDenied('geolocation', 'Location') : 'no',
        stop: () => halt('geolocation'),
        render: ctx => {
            if (!('geolocation' in navigator)) return [];
            const state = h('p', { class: 'd-note' }, 'Not locating');
            const accuracy = position => `accurate to ${Math.round(position.coords.accuracy)} m`;
            const element = 'HTMLGeolocationElement' in window && h('geolocation', {
                onlocation: () => {
                    if (element.position) ctx.prove(`Position through the <geolocation> element, ${accuracy(element.position)}`);
                    else if (element.error) ctx.fail(element.error);
                }
            });
            return [
                runner(ctx, 'geolocation', 'Follow my position', end => {
                    let fixes = 0;
                    const id = navigator.geolocation.watchPosition(position => {
                        state.textContent = `${plural(++fixes, 'position')} received, last one ${accuracy(position)}`;
                        if (fixes === 1) ctx.prove(`Position received, ${accuracy(position)}`);
                    }, err => {
                        if (err.code !== err.PERMISSION_DENIED) return ctx.line('No position at the moment, still trying.', 'warn');
                        end();
                        ctx.line('Location was not granted.', 'warn');
                    }, { enableHighAccuracy: true, timeout: 30000 });
                    state.textContent = 'Waiting for the first position';
                    return () => {
                        navigator.geolocation.clearWatch(id);
                        state.textContent = 'Not locating';
                    };
                }),
                state,
                element && h('p', {}, 'The same as a button the browser draws, which can also undo an earlier refusal:'),
                element
            ].filter(Boolean);
        }
    });

    // ---- motion sensors
    Lab.register({
        id: 'motion-sensors',
        group: 'device',
        title: 'Tilt and motion',
        what: 'Reads the tilt and acceleration sensors. Tilt the device and the dot rolls like the bubble of a spirit level.',
        where: 'Phones and tablets; iOS asks for permission.',
        docs: `${MDN}Device_orientation_events`,
        support: () => !('DeviceOrientationEvent' in window) ? 'no'
            : HANDHELD ? 'ready' : ['no', 'The browser has the interface, but computers rarely have the sensors.'],
        stop: () => halt('motion-sensors'),
        render: ctx => {
            if (!('DeviceOrientationEvent' in window)) return [];
            const dot = h('i');
            const state = h('p', { class: 'd-note' }, 'Not measuring');
            return [
                h('div', { class: 'd-level', 'aria-hidden': 'true' }, dot),
                runner(ctx, 'motion-sensors', 'Read the sensors', async end => {
                    const answers = await Promise.all([globalThis.DeviceMotionEvent, DeviceOrientationEvent].map(type => type?.requestPermission?.()));
                    if (answers.includes('denied')) throw new Error('Access to the sensors was denied');
                    let tilt = '';
                    let force = '';
                    const show = () => { state.textContent = [tilt, force].filter(Boolean).join(', '); };
                    const onTilt = e => {
                        if (e.beta === null) return;
                        const clamp = n => Math.max(-56, Math.min(56, n * 1.5));
                        dot.style.transform = `translate(${clamp(-e.gamma)}px, ${clamp(-e.beta)}px)`;
                        tilt = `tilt ${Math.round(e.beta)}° and ${Math.round(e.gamma)}°`;
                        show();
                    };
                    const onMotion = e => {
                        const a = e.accelerationIncludingGravity;
                        if (typeof a?.x !== 'number') return;
                        force = `acceleration ${Math.hypot(a.x, a.y, a.z).toFixed(1)} m/s²`;
                        show();
                    };
                    addEventListener('deviceorientation', onTilt);
                    addEventListener('devicemotion', onMotion);
                    state.textContent = 'Waiting for the sensors';
                    const timer = setTimeout(() => {
                        if (tilt || force) return ctx.prove(`Sensors report ${[tilt, force].filter(Boolean).join(', ')}`);
                        end();
                        ctx.line('No sensor answered within 2 s.', 'warn');
                    }, 2000);
                    return () => {
                        clearTimeout(timer);
                        removeEventListener('deviceorientation', onTilt);
                        removeEventListener('devicemotion', onMotion);
                        state.textContent = 'Not measuring';
                    };
                }),
                state
            ];
        }
    });

    // ---- generic sensors
    const vector = s => [s.x, s.y, s.z];
    const SENSORS = {
        Accelerometer: ['m/s²', vector],
        LinearAccelerationSensor: ['m/s²', vector],
        GravitySensor: ['m/s²', vector],
        Gyroscope: ['rad/s', vector],
        Magnetometer: ['µT', vector],
        AbsoluteOrientationSensor: ['quaternion', s => s.quaternion],
        RelativeOrientationSensor: ['quaternion', s => s.quaternion]
    };
    const sensorNames = () => Object.keys(SENSORS).filter(name => name in window);

    Lab.register({
        id: 'generic-sensors',
        group: 'device',
        title: 'Single sensors',
        what: 'The newer interface with one class per sensor and a rate you can set. Starts every sensor this browser knows and shows which ones answer.',
        where: 'Chrome and Edge, useful on phones and tablets; the magnetometer is behind a flag.',
        docs: `${MDN}Sensor_APIs`,
        support: () => !sensorNames().length ? 'no'
            : HANDHELD ? unlessDenied('accelerometer', 'Motion sensors') : ['no', 'The browser has the interface, but computers rarely have the sensors.'],
        stop: () => halt('generic-sensors'),
        render: ctx => {
            if (!sensorNames().length) return [];
            const table = h('pre', { hidden: true });
            return [
                runner(ctx, 'generic-sensors', 'Start all sensors', end => {
                    const rows = new Map();
                    const show = (name, text) => {
                        rows.set(name, text);
                        table.textContent = [...rows].map(([k, v]) => `${k}: ${v}`).join('\n');
                    };
                    const answered = new Set();
                    const sensors = [];
                    const timer = setTimeout(() => {
                        if (answered.size) return ctx.prove(`${answered.size} of ${rows.size} sensors answer: ${[...answered].join(', ')}`);
                        end();
                        ctx.line('No sensor answered within 2 s.', 'warn');
                    }, 2000);
                    table.hidden = false;
                    for (const name of sensorNames()) {
                        const [unit, read] = SENSORS[name];
                        show(name, 'waiting');
                        // The constructor throws if the page around this one forbids the sensor; a missing sensor is an event.
                        try {
                            const sensor = new window[name]({ frequency: 10 });
                            sensor.addEventListener('reading', () => {
                                answered.add(name);
                                show(name, `${read(sensor).map(n => n.toFixed(2)).join(', ')} ${unit}`);
                            });
                            sensor.addEventListener('error', e => show(name, e.error.name === 'NotReadableError' ? 'not in this device' : e.error.name));
                            sensor.start();
                            sensors.push(sensor);
                        } catch (err) { show(name, err.name); }
                    }
                    return () => {
                        clearTimeout(timer);
                        sensors.forEach(sensor => sensor.stop());
                    };
                }),
                table
            ];
        }
    });

    // ---- passkey
    const PASSKEY = 'device-passkey';
    const ALGORITHMS = {
        '-7': ['ES256', { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' }],
        '-257': ['RS256', { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }]
    };

    // Authenticators send ECDSA signatures as ASN.1 DER, WebCrypto takes r and s as 32 bytes each.
    function rawSignature(der) {
        const out = new Uint8Array(64);
        let at = 2;
        for (const end of [32, 64]) {
            const length = der[at + 1];
            const value = der.subarray(at + 2, at + 2 + length).slice(-32);
            out.set(value, end - value.length);
            at += 2 + length;
        }
        return out;
    }

    async function verifies({ response }, passkey, challenge) {
        const client = JSON.parse(new TextDecoder().decode(response.clientDataJSON));
        const sent = atob(client.challenge.replaceAll('-', '+').replaceAll('_', '/'));
        if (client.type !== 'webauthn.get' || sent !== String.fromCharCode(...challenge)) return false;
        const [, algorithm] = ALGORITHMS[passkey.alg];
        const key = await crypto.subtle.importKey('spki', passkey.key, algorithm, false, ['verify']);
        const signed = await new Blob([response.authenticatorData, await crypto.subtle.digest('SHA-256', response.clientDataJSON)]).arrayBuffer();
        const signature = new Uint8Array(response.signature);
        return crypto.subtle.verify(algorithm, key, passkey.alg === -7 ? rawSignature(signature) : signature, signed);
    }

    const canSignal = () => 'signalUnknownCredential' in (globalThis.PublicKeyCredential ?? {});

    async function forgetPasskey() {
        const passkey = await LabDB.get('kv', PASSKEY);
        if (!passkey) return false;
        if (canSignal()) await PublicKeyCredential.signalUnknownCredential({ rpId: location.hostname, credentialId: passkey.id });
        await LabDB.delete('kv', PASSKEY);
        return true;
    }

    Lab.register({
        id: 'passkey',
        group: 'device',
        title: 'Passkey',
        what: 'Creates a passkey and signs in with fingerprint, face or PIN. There is no server here: the page checks the signature itself, which a real service must never leave to the page.',
        where: 'All current browsers.',
        docs: `${MDN}Web_Authentication_API`,
        support: async () => {
            if (!('PublicKeyCredential' in window)) return 'no';
            if (!Lab.WEB) return ['no', 'A passkey belongs to a web address, and a file opened from disk has none.'];
            const builtIn = await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable?.();
            return builtIn ? 'ready' : ['ready', 'This device has no passkey store of its own; a phone or a security key can stand in.'];
        },
        render: ctx => {
            if (!('PublicKeyCredential' in window && Lab.WEB)) return [];
            let passkey = null;
            LabDB.get('kv', PASSKEY).then(stored => { passkey = stored ?? null; }).catch(() => {});
            const known = () => passkey ? [{ type: 'public-key', id: passkey.raw }] : [];
            return [
                h('p', { class: 'why' }, `The passkey is valid for all of ${location.hostname}, not only for this app, and stays in your password manager until you delete it there.`),
                ctx.button('Create a passkey', async () => {
                    let created;
                    try {
                        created = await navigator.credentials.create({
                            publicKey: {
                                challenge: random(32),
                                rp: { name: 'PWA Lab' },
                                user: { id: random(16), name: 'pwa-lab-demo', displayName: 'PWA Lab demo' },
                                pubKeyCredParams: Object.keys(ALGORITHMS).map(alg => ({ type: 'public-key', alg: Number(alg) })),
                                excludeCredentials: known(),
                                authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' },
                                timeout: 120000
                            }
                        });
                    } catch (err) {
                        if (err.name !== 'InvalidStateError') throw err;
                        return ctx.line('The demo passkey exists already. Sign in with it.', 'warn');
                    }
                    const { response } = created;
                    passkey = { id: created.id, raw: created.rawId, key: response.getPublicKey(), alg: response.getPublicKeyAlgorithm() };
                    await LabDB.put('kv', passkey, PASSKEY);
                    ctx.line(`Created, public key of ${passkey.key.byteLength} bytes (${ALGORITHMS[passkey.alg][0]}). Now sign in with it.`);
                }, 'primary'),
                ctx.button('Sign in', async () => {
                    if (!passkey) return ctx.line('Create the passkey first.', 'warn');
                    const challenge = random(32);
                    const used = await navigator.credentials.get({
                        publicKey: { challenge, allowCredentials: known(), userVerification: 'preferred', timeout: 120000 }
                    });
                    if (!await verifies(used, passkey, challenge)) return ctx.line('The signature does not match the public key.', 'error');
                    const checked = new Uint8Array(used.response.authenticatorData)[32] & 4;
                    ctx.prove(`Signature over a fresh challenge verified (${ALGORITHMS[passkey.alg][0]}), user ${checked ? 'verified' : 'present'}`);
                }),
                canSignal() && ctx.button('Remove it', async () => {
                    if (!await forgetPasskey()) return ctx.line('There is no demo passkey.', 'warn');
                    passkey = null;
                    ctx.line('Asked the password manager to drop the passkey. If it is still listed there, delete it by hand.');
                })
            ].filter(Boolean);
        },
        reset: () => forgetPasskey().catch(() => {})
    });
})();

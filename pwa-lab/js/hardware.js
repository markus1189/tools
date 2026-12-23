// Group "hardware": things you plug in, pair or hold against the phone. Contract: docs/pwa-lab.md.
// Names, serial numbers, payloads and tag contents are private. They only appear in nodes built here, never in
// ctx.line() (feeds the debug log), ctx.prove() (feeds the report) or storage. Nothing is written to a device
// unless the user typed it.
(() => {
    const { h } = Lab;
    const MDN = 'https://developer.mozilla.org/en-US/docs/Web/API/';
    const UA = navigator.userAgent;
    const ANDROID = /Android/.test(UA);
    const LINUX = /Linux/.test(UA) && !ANDROID;
    const HOST = location.host || 'this page';
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    const list = items => items.filter(Boolean).join(', ');

    Lab.css(`
        .hw-panel { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; flex-basis: 100%; min-width: 0; }
        .hw-panel > p, .hw-panel > pre, .hw-panel > .wide { flex-basis: 100%; min-width: 0; }
        .hw-panel:empty { display: none; }
        .hw-panel label, .hw-row label { display: inline-flex; align-items: center; gap: 8px; }
        .hw-card { border-left: 2px solid var(--border); padding-left: 12px; }
        .hw-note { color: var(--muted); font-size: .9rem; }
        .hw-title { font-weight: 600; overflow-wrap: anywhere; }
        .hw-row { display: flex; flex-wrap: wrap; gap: 6px 10px; align-items: center; padding: 6px 0; border-top: 1px solid var(--border); font-size: .9rem; }
        .hw-row > span:first-child { flex: 1 1 180px; min-width: 0; overflow-wrap: anywhere; }
        .hw-row small { color: var(--muted); }
        .hw-row .btn { min-height: 36px; padding: 4px 10px; font-size: .85rem; }
        .hw-value { font: .82rem/1.5 var(--mono); flex-basis: 100%; overflow-wrap: anywhere; white-space: pre-wrap; }
        .hw-value:empty { display: none; }
        .hw-short { width: 130px; }
        .hw-sends { font: .78rem/1.4 var(--mono); color: var(--muted); overflow-wrap: anywhere; }
        .hw-sends:empty { display: none; }
        .hw-grow { flex: 1 1 160px; min-width: 0; width: auto !important; }
        .hw-big { font: 600 2rem/1.2 var(--mono); color: var(--accent); }
        .hw-pad { display: flex; flex-wrap: wrap; gap: 4px; flex-basis: 100%; }
        .hw-pad span { font: .75rem/1 var(--mono); padding: 7px 0; width: 38px; text-align: center; border: 1px solid var(--border); border-radius: 6px; }
        .hw-pad .on { background: var(--accent); border-color: var(--accent); color: #1a0a00; }
        .hw-stick { width: 84px; height: 84px; border: 1px solid var(--border); border-radius: 50%; position: relative; background: var(--raised); }
        .hw-stick i { position: absolute; left: 50%; top: 50%; width: 18px; height: 18px; margin: -9px; border-radius: 50%; background: var(--accent); }
        .demo canvas.hw-ink { width: 100%; flex-basis: 100%; height: 240px; background: var(--raised); border: 1px solid var(--border); touch-action: none; }
        .hw-mouse { flex-basis: 100%; border: 1px dashed var(--border); border-radius: 12px; padding: 28px 16px; text-align: center; color: var(--muted); }
    `);

    // ---- helpers
    const hex = (n, digits = 2) => n.toString(16).toUpperCase().padStart(digits, '0');
    const bytesOf = data => new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const hexOf = data => [...bytesOf(data)].map(b => hex(b)).join(' ');
    const asciiOf = data => [...bytesOf(data)].map(b => b > 31 && b < 127 ? String.fromCharCode(b) : '·').join('');
    const note = (...content) => h('p', { class: 'hw-note' }, ...content);
    const label = (text, control) => h('label', {}, text, control);
    const check = (box, text) => h('label', {}, box, text);
    const select = (options, value, name) => h('select', { 'aria-label': name }, ...options.map(([v, text]) => h('option', { value: String(v), selected: v === value }, text ?? String(v))));

    function parseHex(text) {
        const tokens = text.split(/[\s,;:]+/).filter(Boolean).map(token => token.replace(/^0x/i, ''));
        if (!tokens.length || tokens.some(token => !/^(?:[0-9a-f]{2})+$/i.test(token))) throw new Error('Write every byte with two hex digits, for example 01 A0 FF');
        return Uint8Array.from(tokens.join('').match(/../g), pair => parseInt(pair, 16));
    }

    // Text field, button and, next to them, exactly the bytes a press would send.
    function hexField(ctx, name, placeholder, text, send) {
        const sends = h('output', { class: 'hw-sends' });
        const input = h('input', {
            type: 'text', class: 'hw-grow', placeholder, 'aria-label': name, autocapitalize: 'none', autocomplete: 'off', spellcheck: 'false', oninput: () => {
                try {
                    const bytes = parseHex(input.value);
                    sends.textContent = `${plural(bytes.length, 'byte')}: ${hexOf(bytes)}`;
                } catch { sends.textContent = input.value.trim() ? 'not whole bytes yet' : ''; }
            }
        });
        return [input, ctx.button(text, () => send(parseHex(input.value))), sends];
    }

    const permissions = new Map();
    async function denied(name) {
        try {
            if (!permissions.has(name)) {
                const status = await navigator.permissions.query({ name });
                status.addEventListener('change', () => Lab.refreshAll());
                permissions.set(name, status);
            }
            return permissions.get(name).state === 'denied';
        } catch { return false; }
    }
    const blocked = what => ['blocked', `${what} is denied for ${HOST}. The site settings can undo that.`];

    // Startup waits for every support(); an adapter that never answers must not hold it up.
    const within = (ms, promise, fallback) => Promise.race([
        Promise.resolve(promise).catch(() => fallback),
        new Promise(resolve => setTimeout(resolve, ms, fallback))
    ]);

    // Closing a USB, Bluetooth or serial picker rejects with NotFoundError, not AbortError. "No adapter" does too.
    async function choose(ctx, request) {
        try { return await request(); } catch (err) {
            if (err.name !== 'NotFoundError' || !/select|cancel|chosen/i.test(err.message)) throw err;
            ctx.line('Nothing chosen', 'warn');
            return null;
        }
    }

    function feed(max = 60) {
        const node = h('pre', { class: 'wide', hidden: true });
        return {
            node,
            add(text) {
                node.hidden = false;
                node.append(h('div', {}, text));
                while (node.childElementCount > max) node.firstChild.remove();
                node.scrollTop = node.scrollHeight;
            }
        };
    }

    // Devices allowed on an earlier visit: a way back to them, and a way to hand the permission back.
    function remembered(ctx, known, name, open) {
        const node = h('div', { class: 'hw-panel' });
        async function update() {
            const devices = await known().catch(() => []);
            node.replaceChildren(...(devices.length ? [
                note('Allowed earlier, still remembered by the browser:'),
                ...devices.map(device => h('div', { class: 'hw-row wide' },
                    h('span', {}, name(device)),
                    ctx.button('Open', () => open(device)),
                    device.forget && ctx.button('Forget', async () => {
                        await device.forget();
                        ctx.line('Permission given back');
                        update();
                    })))
            ] : []));
        }
        update();
        return { node, update };
    }

    // Lab calls stop() as a method of the feature; render() leaves here what has to end when the row is closed.
    const closers = new WeakMap();
    const onClose = (ctx, fn) => closers.set(ctx, [...closers.get(ctx) ?? [], fn]);
    function stopRow() { return Promise.all((closers.get(this.ctx) ?? []).map(fn => fn())); }
    // For what was still on its way when the row was closed: a picker, a permission, a device that opens slowly.
    const closed = node => !node.closest('details').open;

    // A finished session keeps its values on screen, but nothing to press.
    const freeze = panel => panel.querySelectorAll('button, input, select, label').forEach(el => el.remove());

    // ---- Bluetooth
    const BASE_UUID = '-0000-1000-8000-00805f9b34fb';
    const SERVICES = {
        1800: 'Generic access', 1801: 'Generic attribute', 1802: 'Immediate alert', 1803: 'Link loss', 1804: 'Transmit power',
        1805: 'Current time', 1808: 'Glucose', 1809: 'Health thermometer', '180a': 'Device information', '180d': 'Heart rate',
        '180e': 'Phone alert status', '180f': 'Battery', 1810: 'Blood pressure', 1814: 'Running speed and cadence',
        1815: 'Automation IO', 1816: 'Cycling speed and cadence', 1818: 'Cycling power', 1819: 'Location and navigation',
        '181a': 'Environmental sensing', '181b': 'Body composition', '181c': 'User data', '181d': 'Weight scale',
        1822: 'Pulse oximeter', 1826: 'Fitness machine', ffe0: 'HM-10 serial module',
        '6e400001-b5a3-f393-e0a9-e50e24dcca9e': 'Nordic UART',
        '00001523-1212-efde-1523-785feabcd123': 'Nordic LED and button',
        '00467768-6228-2272-4663-277478268000': 'Improv Wi-Fi setup (ESPHome)',
        'ebe0ccb0-7a0a-4b0c-8a1a-6ff2997da3a6': 'Xiaomi thermometer'
    };
    const CHARACTERISTICS = {
        '2a00': 'Device name', '2a01': 'Appearance', '2a04': 'Preferred connection parameters', '2a05': 'Service changed',
        '2a06': 'Alert level', '2a07': 'Transmit power', '2a19': 'Battery level', '2a1c': 'Temperature measurement',
        '2a23': 'System ID', '2a24': 'Model number', '2a26': 'Firmware revision', '2a27': 'Hardware revision',
        '2a28': 'Software revision', '2a29': 'Manufacturer', '2a2b': 'Current time', '2a35': 'Blood pressure measurement',
        '2a37': 'Heart rate measurement', '2a38': 'Body sensor location', '2a39': 'Heart rate control point', '2a50': 'PnP ID',
        '2a53': 'Running measurement', '2a5b': 'Cycling measurement', '2a63': 'Cycling power measurement', '2a6d': 'Pressure',
        '2a6e': 'Temperature', '2a6f': 'Humidity', '2a9d': 'Weight measurement', '2aa6': 'Central address resolution',
        ffe1: 'HM-10 data',
        '6e400002-b5a3-f393-e0a9-e50e24dcca9e': 'UART receive (write here)',
        '6e400003-b5a3-f393-e0a9-e50e24dcca9e': 'UART transmit (notifies)'
    };
    const shortUuid = uuid => uuid.startsWith('0000') && uuid.endsWith(BASE_UUID) ? uuid.slice(4, 8) : uuid;
    const uuidName = (names, uuid) => names[shortUuid(uuid)] ?? (shortUuid(uuid).length === 4 ? `Unknown 0x${shortUuid(uuid).toUpperCase()}` : uuid);
    const DEFAULT_SERVICES = Object.keys(SERVICES).map(id => id.length === 4 ? parseInt(id, 16) : id);
    const TEXT = ['2a00', '2a24', '2a26', '2a27', '2a28', '2a29'];

    function heartRate(view) {
        const flags = view.getUint8(0);
        let at = 1;
        const bpm = flags & 1 ? view.getUint16(at, true) : view.getUint8(at);
        at += flags & 1 ? 2 : 1;
        if (flags & 8) at += 2;
        const beats = [];
        if (flags & 16) for (; at + 1 < view.byteLength; at += 2) beats.push(Math.round(view.getUint16(at, true) / 1.024));
        return list([`${bpm} bpm`, flags & 4 && (flags & 2 ? 'skin contact' : 'no skin contact'), beats.length && `beat interval ${beats.join(', ')} ms`]);
    }

    function describe(uuid, view) {
        const id = shortUuid(uuid);
        try {
            if (TEXT.includes(id)) return new TextDecoder().decode(view).replace(/\0+$/, '');
            if (id === '2a19') return `${view.getUint8(0)} %`;
            if (id === '2a37') return heartRate(view);
            if (id === '2a38') return ['other', 'chest', 'wrist', 'finger', 'hand', 'ear lobe', 'foot'][view.getUint8(0)] ?? 'unknown place';
            if (id === '2a07') return `${view.getInt8(0)} dBm`;
            if (id === '2a6e') return `${(view.getInt16(0, true) / 100).toFixed(2)} °C`;
            if (id === '2a6f') return `${(view.getUint16(0, true) / 100).toFixed(2)} %`;
            if (id === '2a6d') return `${(view.getUint32(0, true) / 1000).toFixed(1)} hPa`;
            if (id === '2a50') return `vendor 0x${hex(view.getUint16(1, true), 4)}, product 0x${hex(view.getUint16(3, true), 4)}, version 0x${hex(view.getUint16(5, true), 4)}`;
        } catch (err) {
            if (!(err instanceof RangeError)) throw err;
        }
        return view.byteLength ? `${hexOf(view)}   ${asciiOf(view)}` : '(empty)';
    }

    async function bluetoothSession(ctx, host, device, onStart, onEnd) {
        const status = note('Connecting');
        const tree = h('div', { class: 'wide' });
        const values = new Map();
        const notified = new Map();
        let ended = false;
        let stop;
        const stopped = new Promise((_, reject) => { stop = reject; });
        stopped.catch(() => {});

        function end(text) {
            if (ended) return;
            ended = true;
            device.removeEventListener('gattserverdisconnected', lost);
            device.gatt.disconnect();
            stop(new Error(text));
            status.textContent = text;
            freeze(panel);
            const total = [...notified.values()].reduce((a, b) => a + b, 0);
            if (total) ctx.prove(`${plural(total, 'notification')} received from ${plural(notified.size, 'characteristic')}`);
            onEnd();
        }
        const lost = () => {
            ctx.line('The device disconnected', 'warn');
            end('Disconnected by the device');
        };

        const panel = h('div', { class: 'hw-panel hw-card' },
            h('p', { class: 'hw-title' }, device.name || 'Device without a name'), status,
            ctx.button('Disconnect', () => { end('Disconnected'); ctx.line('Disconnected'); }), tree);
        host.replaceChildren(panel);
        onStart(end);
        device.addEventListener('gattserverdisconnected', lost);

        // GATT allows one operation at a time; a second one fails with "GATT operation already in progress".
        let queue = Promise.resolve();
        const gatt = fn => {
            const run = Promise.race([queue.then(fn), stopped]);
            queue = run.catch(() => {});
            return run;
        };

        const reading = new Set();
        const read = async characteristic => {
            const view = await gatt(async () => {
                reading.add(characteristic);
                try { return await characteristic.readValue(); } finally { reading.delete(characteristic); }
            });
            values.get(characteristic).textContent = describe(characteristic.uuid, view);
            return view;
        };

        function characteristicRow(characteristic) {
            const { uuid, properties: can } = characteristic;
            const value = h('div', { class: 'hw-value' });
            values.set(characteristic, value);
            const shown = fn => async () => {
                try { await fn(); } catch (err) { if (!ended) value.textContent = err.message; }
            };
            const onValue = ({ target }) => {
                // The answer to a read fires the same event as a notification.
                if (reading.has(characteristic)) return;
                const count = (notified.get(characteristic) ?? 0) + 1;
                notified.set(characteristic, count);
                value.textContent = `${describe(uuid, target.value)}   (${count})`;
                if (count === 1) ctx.prove(`First notification received (${CHARACTERISTICS[shortUuid(uuid)] ?? 'a characteristic this page has no name for'})`);
            };
            let listening = false;
            const notify = (can.notify || can.indicate) && ctx.button('Notify', shown(async () => {
                if (listening) {
                    characteristic.removeEventListener('characteristicvaluechanged', onValue);
                    listening = false;
                    notify.textContent = 'Notify';
                    return gatt(() => characteristic.stopNotifications());
                }
                await gatt(() => characteristic.startNotifications());
                characteristic.addEventListener('characteristicvaluechanged', onValue);
                listening = true;
                notify.textContent = 'Stop';
                if (!notified.has(characteristic)) value.textContent = 'Waiting for the first value';
            }));
            const writable = can.write || can.writeWithoutResponse;
            return h('div', { class: 'hw-row' },
                h('span', {}, uuidName(CHARACTERISTICS, uuid), ' ', h('small', {}, list([
                    can.read && 'read', can.write && 'write', can.writeWithoutResponse && 'write without response', can.notify && 'notify', can.indicate && 'indicate'
                ]))),
                can.read && ctx.button('Read', shown(() => read(characteristic))),
                notify,
                ...(writable ? hexField(ctx, `Bytes for ${uuidName(CHARACTERISTICS, uuid)}`, 'Bytes in hex', 'Write', data => shown(async () => {
                    await gatt(() => can.write ? characteristic.writeValueWithResponse(data) : characteristic.writeValueWithoutResponse(data));
                    value.textContent = `Wrote ${plural(data.length, 'byte')}`;
                })()) : []),
                value);
        }

        try {
            const connecting = device.gatt.connect();
            // Chromium can't abort a hanging connect(); if it succeeds after all, the link must not stay open.
            connecting.then(() => { if (ended) device.gatt.disconnect(); }, () => {});
            const timer = setTimeout(() => stop(new Error('No connection within 30 s. Is the device awake and not connected to another app?')), 30000);
            const server = await Promise.race([connecting, stopped]).finally(() => clearTimeout(timer));
            status.textContent = 'Connected, reading its services';

            const services = await gatt(() => server.getPrimaryServices()).catch(err => {
                if (['NotFoundError', 'SecurityError'].includes(err.name)) return [];
                throw err;
            });
            const all = [];
            for (const service of services) {
                const found = await gatt(() => service.getCharacteristics()).catch(err => {
                    if (err.name === 'NotFoundError') return [];
                    throw err;
                });
                all.push(...found);
                tree.append(h('div', {}, h('p', { class: 'hw-title', style: 'margin-top:10px' }, uuidName(SERVICES, service.uuid)), ...found.map(characteristicRow)));
            }
            status.textContent = services.length ? `Connected, ${plural(services.length, 'service')} visible to this page`
                : 'Connected, but the device offers none of the services this page asked for. Add its service UUID above and choose it again.';

            let battery = null;
            for (const characteristic of all) {
                const id = shortUuid(characteristic.uuid);
                const standard = id === '2a19' || (shortUuid(characteristic.service.uuid) === '180a' && (TEXT.includes(id) || id === '2a50'));
                if (!standard || !characteristic.properties.read) continue;
                const view = await read(characteristic).catch(() => null);
                if (id === '2a19' && view) battery = view.getUint8(0);
            }
            if (ended) return;
            ctx.prove(list([plural(services.length, 'service'), plural(all.length, 'characteristic'), battery !== null && `battery ${battery} %`]));
        } catch (err) {
            if (ended) return;
            end('Not connected');
            throw err;
        }
    }

    Lab.register({
        id: 'web-bluetooth',
        group: 'hardware',
        stop: stopRow,
        title: 'Bluetooth Low Energy',
        what: 'Connects to a sensor, watch, lamp or board you choose, lists what it offers, reads its battery and maker, and shows live values such as a heart rate.',
        where: 'Chrome and Edge on Android, Windows, macOS and ChromeOS; on Linux behind a flag. Not Firefox, not Safari.',
        docs: `${MDN}Web_Bluetooth_API`,
        support: async () => {
            if (!('bluetooth' in navigator)) {
                return LINUX && /Chrome\//.test(UA) ? ['no', 'Chrome on Linux keeps it behind chrome://flags/#enable-web-bluetooth.'] : 'no';
            }
            return await within(3000, navigator.bluetooth.getAvailability(), true) ? 'ready' : ['manual', 'The browser finds no Bluetooth adapter. Switch it on or plug one in.'];
        },
        init: ctx => {
            if (!('bluetooth' in navigator)) return;
            navigator.bluetooth.addEventListener('availabilitychanged', ctx.refresh);
            // Chromium 159 has no availabilitychanged; coming back from the system settings gives the window focus.
            addEventListener('focus', ctx.refresh);
        },
        render: ctx => {
            if (!('bluetooth' in navigator)) return [];
            const host = h('div', { class: 'hw-panel' });
            const own = h('input', { type: 'text', placeholder: 'Own service UUIDs, e.g. fe95, 12345678-…', 'aria-label': 'Own service UUIDs' });
            const known = navigator.bluetooth.getDevices && remembered(ctx, () => navigator.bluetooth.getDevices(), d => d.name || 'Device without a name', open);

            const ownServices = () => own.value.split(/[\s,;]+/).filter(Boolean).map(text =>
                BluetoothUUID.getService(/^(0x)?([0-9a-f]{4}|[0-9a-f]{8})$/i.test(text) ? parseInt(text, 16) : text.toLowerCase()));

            let current = null;
            onClose(ctx, () => current?.('Closed'));
            async function start(device) {
                if (closed(host)) return;
                current?.('Closed');
                await bluetoothSession(ctx, host, device, end => { current = end; }, () => known?.update());
            }
            async function open(device) {
                // After a browser restart Chrome connects to a remembered device only once it has heard its advertisement.
                if (device.watchAdvertisements && !device.gatt.connected) {
                    const heard = new AbortController();
                    const seen = new Promise(resolve => device.addEventListener('advertisementreceived', resolve, { once: true, signal: heard.signal }));
                    await device.watchAdvertisements({ signal: heard.signal }).catch(() => heard.abort());
                    if (!heard.signal.aborted) await within(8000, seen);
                    heard.abort();
                }
                await start(device);
            }
            const pick = options => async () => {
                const device = await choose(ctx, () => navigator.bluetooth.requestDevice({ ...options, optionalServices: [...DEFAULT_SERVICES, ...ownServices()] }));
                if (!device) return;
                known?.update();
                await start(device);
            };
            return [
                ctx.button('Choose a device', pick({ acceptAllDevices: true }), 'primary'),
                ctx.button('Only heart rate sensors', pick({ filters: [{ services: ['heart_rate'] }] })),
                own,
                note(`A page sees only services it asked for before the picker opened. This one asks for ${DEFAULT_SERVICES.length} common ones; add others above. The browser never shows keyboards’ HID service, security keys and serial numbers.`),
                known?.node,
                host
            ].filter(Boolean);
        }
    });

    // ---- USB
    const USB_CLASSES = {
        0: 'defined per interface', 1: 'audio', 2: 'communication (CDC)', 3: 'input device (HID)', 5: 'physical', 6: 'camera (PTP)', 7: 'printer',
        8: 'mass storage', 9: 'hub', 10: 'CDC data', 11: 'smart card', 13: 'content security', 14: 'video', 15: 'personal healthcare',
        16: 'audio/video', 17: 'billboard', 18: 'USB-C bridge', 220: 'diagnostic', 224: 'wireless controller', 239: 'miscellaneous',
        254: 'application specific', 255: 'vendor specific'
    };
    const PROTECTED = [1, 3, 8, 11, 14, 16, 224];
    const usbClass = code => USB_CLASSES[code] ?? `class 0x${hex(code)}`;
    const ids = d => `${hex(d.vendorId, 4)}:${hex(d.productId, 4)}`;
    const usbName = d => `${list([d.manufacturerName, d.productName]) || 'Unnamed device'} (${ids(d)})`;

    // The kernel lists hidraw and usb nodes as root only; the rule is the documented way to open them.
    const udev = (rule, reason) => [
        note(reason),
        h('pre', { class: 'wide' }, `# /etc/udev/rules.d/50-my-device.rules, then plug it in again\n${rule}`)
    ];

    const GET_DESCRIPTOR = 6;
    async function descriptor(device, type, index, language, length) {
        const { status, data } = await device.controlTransferIn({
            requestType: 'standard', recipient: 'device', request: GET_DESCRIPTOR, value: type << 8 | index, index: language
        }, length);
        if (status !== 'ok') throw new Error(`The device answered “${status}”`);
        return data;
    }

    const usbSessions = new Map();
    const usbLists = new Set();

    async function usbSession(ctx, host, device) {
        await Promise.all([...usbSessions.values()].map(other => other('Closed')));
        if (closed(host)) return;
        const status = note();
        const info = h('div', { class: 'wide' });
        const output = h('pre', { class: 'wide', hidden: true });
        const tree = h('div', { class: 'wide' });
        const claimed = new Set();
        let opening = null;
        let closing = null;

        const show = (...lines) => {
            output.hidden = false;
            output.textContent = lines.filter(Boolean).join('\n');
        };
        // Whoever opens the device next awaits this: open() fails while a close() is still running.
        function end(text) {
            return closing ??= (async () => {
                status.textContent = text;
                freeze(panel);
                await opening?.catch(() => {});
                if (device.opened) await device.close().catch(err => { if (device.opened) ctx.fail(err); });
                usbSessions.delete(device);
            })();
        }
        const release = async () => {
            await end('Closed');
            if (!device.opened) ctx.line('Device closed, interfaces released');
        };

        const describeDevice = async () => {
            const raw = await descriptor(device, 1, 0, 0, 18);
            const matches = raw.byteLength === 18 && raw.getUint8(1) === 1 && raw.getUint16(8, true) === device.vendorId;
            const head = await descriptor(device, 2, 0, 0, 9);
            const full = await descriptor(device, 2, 0, 0, head.getUint16(2, true));
            const flags = full.getUint8(7);
            show(`Device descriptor, ${raw.byteLength} bytes`, hexOf(raw), '',
                `Configuration descriptor, ${full.byteLength} bytes`, hexOf(full), '',
                `Power: ${flags & 64 ? 'has its own supply' : 'from the bus'}, asks for up to ${full.getUint8(8) * (device.usbVersionMajor >= 3 ? 8 : 2)} mA${flags & 32 ? ', can wake the computer' : ''}`);
            if (!matches) throw new Error('The answer is no valid device descriptor');
            const interfaces = device.configurations.flatMap(c => c.interfaces);
            ctx.prove(`Device descriptor read over a control transfer (${raw.byteLength} bytes, vendor ID matches), ${plural(device.configurations.length, 'configuration')}, ${plural(interfaces.length, 'interface')}`);
        };

        const describeStrings = async () => {
            const raw = await descriptor(device, 1, 0, 0, 18);
            const languages = await descriptor(device, 3, 0, 0, 255);
            if (languages.byteLength < 4) throw new Error('The device has no string descriptors');
            const language = languages.getUint16(2, true);
            const lines = [`Language 0x${hex(language, 4)}`];
            for (const [what, at] of [['Manufacturer', 14], ['Product', 15], ['Serial number', 16]]) {
                const index = raw.getUint8(at);
                if (!index) { lines.push(`${what}: none`); continue; }
                const data = await descriptor(device, 3, index, language, 255);
                lines.push(`${what}: ${new TextDecoder('utf-16le').decode(new DataView(data.buffer, data.byteOffset + 2, data.getUint8(0) - 2))}`);
            }
            show(...lines);
            ctx.prove(`${plural(lines.length - 1, 'string descriptor')} read in language 0x${hex(language, 4)}`);
        };

        function endpointRow(endpoint) {
            const value = h('div', { class: 'hw-value' });
            const kind = `${endpoint.direction === 'in' ? 'IN' : 'OUT'} ${endpoint.endpointNumber}, ${endpoint.type}, ${endpoint.packetSize} bytes`;
            const row = h('div', { class: 'hw-row' }, h('span', {}, `Endpoint ${kind}`));
            if (endpoint.type === 'isochronous') return row;
            if (endpoint.direction === 'in') {
                // A transfer can't be cancelled on its own: after Stop the last one stays pending and must find itself outdated.
                let run = null;
                let total = 0;
                const button = ctx.button('Listen', () => {
                    if (run) { run = null; button.textContent = 'Listen'; return; }
                    const mine = run = {};
                    button.textContent = 'Stop';
                    (async () => {
                        while (run === mine && !closing) {
                            const { status: result, data } = await device.transferIn(endpoint.endpointNumber, endpoint.packetSize);
                            if (result === 'stall') { await device.clearHalt('in', endpoint.endpointNumber); continue; }
                            if (!data?.byteLength) continue;
                            if (!total) ctx.prove(`First ${data.byteLength} bytes received from a ${endpoint.type} endpoint`);
                            total += data.byteLength;
                            value.textContent = `${hexOf(data)}\n${asciiOf(data)}   (${total} bytes in all)`;
                        }
                    })().catch(err => {
                        if (run !== mine) return;
                        run = null;
                        button.textContent = 'Listen';
                        if (!closing && err.name !== 'AbortError') value.textContent = err.message;
                    });
                });
                row.append(button);
            } else {
                row.append(...hexField(ctx, `Bytes for endpoint ${endpoint.endpointNumber}`, 'Bytes in hex', 'Send', async data => {
                    const { status: result, bytesWritten } = await device.transferOut(endpoint.endpointNumber, data);
                    value.textContent = `${result}, ${bytesWritten} bytes written`;
                }));
            }
            row.append(value);
            return row;
        }

        function drawTree() {
            tree.replaceChildren(...device.configurations.flatMap(configuration => {
                const active = device.configuration?.configurationValue === configuration.configurationValue;
                return [
                    h('div', { class: 'hw-row' },
                        h('span', {}, h('b', {}, `Configuration ${configuration.configurationValue}`), ' ', h('small', {}, list([configuration.configurationName, active && 'active']))),
                        !active && ctx.button('Select', async () => { await device.selectConfiguration(configuration.configurationValue); drawTree(); })),
                    ...configuration.interfaces.flatMap(item => {
                        const number = item.interfaceNumber;
                        const guarded = item.alternates.some(a => PROTECTED.includes(a.interfaceClass));
                        const held = active && claimed.has(number);
                        return [
                            h('div', { class: 'hw-row' },
                                h('span', {}, `Interface ${number}: ${usbClass(item.alternate.interfaceClass)} `, h('small', {}, list([
                                    item.alternate.interfaceName, item.alternates.length > 1 && `${item.alternates.length} alternate settings`, guarded && 'protected, the browser keeps it'
                                ]))),
                                active && !guarded && ctx.button(held ? 'Release' : 'Claim', async () => {
                                    if (held) { await device.releaseInterface(number); claimed.delete(number); return drawTree(); }
                                    await device.claimInterface(number).catch(err => {
                                        throw err.name === 'NetworkError' ? new Error('Another driver or program holds this interface') : err;
                                    });
                                    claimed.add(number);
                                    ctx.line('Interface claimed', 'success');
                                    drawTree();
                                })),
                            ...item.alternate.endpoints.map(e => held ? endpointRow(e)
                                : h('div', { class: 'hw-row' }, h('span', {}, h('small', {}, `Endpoint ${e.direction.toUpperCase()} ${e.endpointNumber}, ${e.type}, ${e.packetSize} bytes`))))
                        ];
                    })
                ];
            }));
        }

        const panel = h('div', { class: 'hw-panel hw-card' },
            h('p', { class: 'hw-title' }, usbName(device)), status,
            ctx.button('Read descriptors', describeDevice),
            ctx.button('Read strings', describeStrings),
            ctx.button('Close', release),
            output, info, tree);
        host.replaceChildren(panel);
        info.append(note(list([
            `USB ${device.usbVersionMajor}.${device.usbVersionMinor}.${device.usbVersionSubminor}`,
            `device class: ${usbClass(device.deviceClass)}`,
            `device version ${device.deviceVersionMajor}.${device.deviceVersionMinor}.${device.deviceVersionSubminor}`,
            device.serialNumber && `serial number ${device.serialNumber}`
        ])));
        drawTree();
        usbSessions.set(device, end);
        try {
            if (!device.opened) await (opening = device.open());
        } catch (err) {
            if (closing) return;
            end('Could not be opened');
            if (LINUX && err.name === 'SecurityError') {
                info.append(...udev(`SUBSYSTEM=="usb", ATTR{idVendor}=="${hex(device.vendorId, 4).toLowerCase()}", ATTR{idProduct}=="${hex(device.productId, 4).toLowerCase()}", MODE="0660", TAG+="uaccess"`,
                    'Linux gives USB devices to root only. This rule hands this one to the person logged in:'));
            }
            throw err;
        }
        if (closing) return;
        status.textContent = 'Open';
        drawTree();
    }

    Lab.register({
        id: 'web-usb',
        group: 'hardware',
        stop: stopRow,
        title: 'USB devices',
        what: 'Opens a USB device you choose, shows how it is built, reads its descriptors, and can listen to and write to its endpoints.',
        where: 'Chrome and Edge on desktop and Android. Not Firefox, not Safari.',
        docs: `${MDN}WebUSB_API`,
        support: () => 'usb' in navigator ? 'ready' : 'no',
        init: ctx => {
            if (!('usb' in navigator)) return;
            navigator.usb.addEventListener('connect', () => {
                ctx.line('A device you allowed was plugged in');
                usbLists.forEach(l => l.update());
            });
            navigator.usb.addEventListener('disconnect', ({ device }) => {
                ctx.line('A device you allowed was unplugged', 'warn');
                usbSessions.get(device)?.('Unplugged');
                usbLists.forEach(l => l.update());
            });
        },
        render: ctx => {
            if (!('usb' in navigator)) return [];
            const host = h('div', { class: 'hw-panel' });
            const open = device => usbSession(ctx, host, device);
            onClose(ctx, () => Promise.all([...usbSessions.values()].map(end => end('Closed'))));
            const known = remembered(ctx, () => navigator.usb.getDevices(), usbName, open);
            usbLists.add(known);
            return [
                ctx.button('Choose a USB device', async () => {
                    const device = await choose(ctx, () => navigator.usb.requestDevice({ filters: [] }));
                    if (!device) return;
                    known.update();
                    await open(device);
                }, 'primary'),
                note('Keyboards, mice, sound cards, webcams, USB sticks, smart card readers and Bluetooth dongles are protected: the browser lists them at most, their interfaces stay closed. ',
                    LINUX || ANDROID ? 'Claiming a serial chip or a printer takes it away from the system driver until you release it.' : 'An interface the system already drives can’t be claimed.'),
                known.node, host
            ];
        }
    });

    // ---- HID
    const USAGE_PAGES = {
        1: 'Desktop', 2: 'Simulation', 3: 'VR', 5: 'Game', 6: 'Device controls', 7: 'Keyboard', 8: 'LED', 9: 'Button', 11: 'Telephony', 12: 'Consumer',
        13: 'Digitizer', 14: 'Haptics', 15: 'Force feedback', 20: 'Display', 32: 'Sensor', 64: 'Medical', 89: 'Lighting', 128: 'Monitor',
        132: 'Power', 133: 'Battery', 140: 'Barcode scanner', 141: 'Scale', 0xF1D0: 'FIDO'
    };
    const USAGES = {
        0x10001: 'pointer', 0x10002: 'mouse', 0x10004: 'joystick', 0x10005: 'gamepad', 0x10006: 'keyboard', 0x10007: 'keypad', 0x10008: 'multi-axis controller',
        0x10030: 'X', 0x10031: 'Y', 0x10032: 'Z', 0x10033: 'Rx', 0x10034: 'Ry', 0x10035: 'Rz', 0x10036: 'slider', 0x10037: 'dial', 0x10038: 'wheel', 0x10039: 'hat switch',
        0x10080: 'system control', 0xC0001: 'media keys', 0xC00B5: 'next', 0xC00B6: 'previous', 0xC00CD: 'play/pause', 0xC00E2: 'mute', 0xC00E9: 'volume up', 0xC00EA: 'volume down',
        0xB0005: 'headset', 0xB0020: 'hook', 0xB002F: 'phone mute', 0x8009: 'mute light', 0x8017: 'off-hook light', 0x8018: 'ring light'
    };
    const usageName = usage => {
        const page = usage >>> 16;
        const id = usage & 0xFFFF;
        return USAGES[usage] ?? (page === 9 ? `button ${id}` : `${USAGE_PAGES[page] ?? (page >= 0xFF00 ? 'Vendor' : `Page 0x${hex(page, 4)}`)} 0x${hex(id)}`);
    };
    const hidName = d => `${d.productName || 'Unnamed device'} (${ids(d)})`;
    const reportSize = report => Math.ceil(report.items.reduce((bits, i) => bits + i.reportSize * i.reportCount, 0) / 8);

    function hidReports(device) {
        const found = [];
        const walk = collection => {
            for (const [kind, reports] of [['input', collection.inputReports], ['output', collection.outputReports], ['feature', collection.featureReports]]) {
                for (const report of reports ?? []) found.push({ kind, report, collection });
            }
            (collection.children ?? []).forEach(walk);
        };
        device.collections.forEach(walk);
        return found;
    }

    function decodeReport(report, data) {
        const bytes = bytesOf(data);
        const fields = [];
        let at = 0;
        for (const item of report.items) {
            for (let i = 0; i < item.reportCount; i++, at += item.reportSize) {
                if (item.isConstant || item.reportSize > 32 || at + item.reportSize > bytes.length * 8) continue;
                let value = 0;
                for (let bit = 0; bit < item.reportSize; bit++) value += (bytes[(at + bit) >> 3] >> ((at + bit) & 7) & 1) * 2 ** bit;
                if (item.logicalMinimum < 0 && value >= 2 ** (item.reportSize - 1)) value -= 2 ** item.reportSize;
                if (item.isArray) { if (value) fields.push(`code ${value}`); continue; }
                const usage = item.isRange ? Math.min(item.usageMinimum + i, item.usageMaximum) : item.usages?.[Math.min(i, item.usages.length - 1)];
                const name = usage === undefined ? 'value' : usageName(usage);
                if (item.reportSize > 1) fields.push(`${name} ${value}`);
                else if (value) fields.push(`${name} on`);
            }
        }
        return fields.length > 40 ? '' : fields.join(', ');
    }

    const hidSessions = new Map();
    const hidLists = new Set();

    async function hidSession(ctx, host, device) {
        await hidSessions.get(device)?.('Reopened');
        if (closed(host)) return;
        const all = hidReports(device);
        const status = note();
        const extra = h('div', { class: 'wide' });
        const live = h('div', { class: 'wide' });
        const latest = new Map();
        const cells = new Map();
        let count = 0;
        let started = 0;
        let drawing = 0;
        let opening = null;
        let closing = null;

        function end(text) {
            return closing ??= (async () => {
                clearTimeout(drawing);
                device.removeEventListener('inputreport', onReport);
                status.textContent = text;
                freeze(panel);
                if (count) ctx.prove(`${plural(count, 'input report')} received, ${plural(cells.size, 'report type')}`);
                await opening?.catch(() => {});
                if (device.opened) await device.close().catch(err => { if (device.opened) ctx.fail(err); });
                hidSessions.delete(device);
            })();
        }

        // A gaming mouse sends 1000 reports a second; only the latest of each kind is drawn.
        function draw() {
            drawing = 0;
            for (const [id, data] of latest) {
                if (!cells.has(id)) {
                    cells.set(id, h('div', { class: 'hw-value' }));
                    live.append(h('div', { class: 'hw-row' }, h('span', {}, id ? `Input report ${id}` : 'Input report'), cells.get(id)));
                }
                const known = all.find(r => r.kind === 'input' && r.report.reportId === id);
                cells.get(id).textContent = `${hexOf(data)}${known ? `\n${decodeReport(known.report, data)}` : ''}`;
            }
            latest.clear();
            const seconds = (performance.now() - started) / 1000;
            status.textContent = `Open, ${plural(count, 'report')}${seconds > 1 ? `, ${(count / seconds).toFixed(0)} per second` : ''}`;
        }
        function onReport({ reportId, data }) {
            if (!count) {
                started = performance.now();
                ctx.prove(`First input report received, ${data.byteLength} bytes; the device declares ${plural(device.collections.length, 'collection')} and ${plural(all.length, 'report')}`);
            }
            count++;
            latest.set(reportId, data);
            drawing ||= setTimeout(draw, 60);
        }

        function structure(collection, depth = 0) {
            const reports = kind => (collection[`${kind}Reports`] ?? []).map(r => `${kind} report ${r.reportId}: ${plural(reportSize(r), 'byte')}`);
            return [`${'  '.repeat(depth)}${usageName(collection.usagePage * 65536 + collection.usage)}`,
                ...['input', 'output', 'feature'].flatMap(reports).map(line => `${'  '.repeat(depth + 1)}${line}`),
                ...(collection.children ?? []).flatMap(child => structure(child, depth + 1))];
        }

        const features = all.filter(r => r.kind === 'feature').map(({ report }) => {
            const value = h('div', { class: 'hw-value' });
            return h('div', { class: 'hw-row wide' }, h('span', {}, `Feature report ${report.reportId}`), ctx.button('Read', async () => {
                const data = await device.receiveFeatureReport(report.reportId);
                value.textContent = hexOf(data);
                ctx.prove(`Feature report read, ${plural(data.byteLength, 'byte')}`);
            }), value);
        });

        const sendable = all.filter(r => r.kind !== 'input');
        const target = select(sendable.map(({ kind, report }, i) => [i, `${kind} report ${report.reportId} (${plural(reportSize(report), 'byte')})`]), 0, 'Report to send');
        const send = sendable.length ? h('div', { class: 'hw-row wide' }, target, ...hexField(ctx, 'Report bytes', 'Bytes in hex, without the report ID', 'Send', async data => {
            const { kind, report } = sendable[target.value];
            await (kind === 'output' ? device.sendReport(report.reportId, data) : device.sendFeatureReport(report.reportId, data));
            ctx.line(`${plural(data.length, 'byte')} sent as ${kind} report`, 'success');
        })) : null;

        const panel = h('div', { class: 'hw-panel hw-card' },
            h('p', { class: 'hw-title' }, hidName(device)), status,
            ctx.button('Close', async () => {
                await end('Closed');
                if (!device.opened) ctx.line('Device closed');
            }),
            h('pre', { class: 'wide' }, device.collections.flatMap(c => structure(c)).join('\n') || 'No collection is visible to pages'),
            extra, live, ...features, send);
        host.append(panel);
        hidSessions.set(device, end);
        try {
            device.addEventListener('inputreport', onReport);
            if (!device.opened) await (opening = device.open());
        } catch (err) {
            if (closing) return;
            end('Could not be opened');
            if (LINUX) {
                extra.append(...udev(`KERNEL=="hidraw*", ATTRS{idVendor}=="${hex(device.vendorId, 4).toLowerCase()}", MODE="0660", TAG+="uaccess"`,
                    'Linux gives raw input devices to root only. This rule hands this one to the person logged in:'));
            }
            throw err;
        }
        if (!closing) status.textContent = 'Open. Press or move something on the device.';
    }

    Lab.register({
        id: 'web-hid',
        group: 'hardware',
        stop: stopRow,
        title: 'Input devices (HID)',
        what: 'Reads gamepads, headset buttons, macro pads, scales and other input devices directly, below the level of keyboard and mouse events.',
        where: 'Chrome and Edge on desktop, Chrome on Android from 158. Not Firefox, not Safari.',
        docs: `${MDN}WebHID_API`,
        support: () => 'hid' in navigator ? 'ready' : 'no',
        init: ctx => {
            if (!('hid' in navigator)) return;
            navigator.hid.addEventListener('connect', () => {
                ctx.line('A device you allowed was plugged in');
                hidLists.forEach(l => l.update());
            });
            navigator.hid.addEventListener('disconnect', ({ device }) => {
                ctx.line('A device you allowed was unplugged', 'warn');
                hidSessions.get(device)?.('Unplugged');
                hidLists.forEach(l => l.update());
            });
        },
        render: ctx => {
            if (!('hid' in navigator)) return [];
            const host = h('div', { class: 'hw-panel' });
            const open = async device => { if (!hidSessions.size) host.replaceChildren(); await hidSession(ctx, host, device); };
            onClose(ctx, () => Promise.all([...hidSessions.values()].map(end => end('Closed'))));
            const known = remembered(ctx, () => navigator.hid.getDevices(), hidName, open);
            hidLists.add(known);
            return [
                ctx.button('Choose an input device', async () => {
                    const devices = await navigator.hid.requestDevice({ filters: [] });
                    if (!devices.length) return ctx.line('Nothing chosen', 'warn');
                    known.update();
                    // One physical device can show up as several HID devices, one per interface.
                    for (const device of devices) await open(device).catch(ctx.fail);
                }, 'primary'),
                note('Keystrokes, mouse movement and security keys are held back by the browser, whatever the page asks for. Reports are sent only when you type one and press Send.'),
                known.node, host
            ];
        }
    });

    // ---- Serial
    const portName = port => {
        const { usbVendorId, usbProductId, bluetoothServiceClassId } = port.getInfo();
        if (usbVendorId !== undefined) return `USB ${hex(usbVendorId, 4)}:${hex(usbProductId ?? 0, 4)}`;
        return bluetoothServiceClassId === undefined ? 'Built-in port' : 'Bluetooth serial port';
    };
    const serialSessions = new Map();
    const serialLists = new Set();
    const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
    const ANSI_START = /\x1b(\[[0-9;?]*)?$/;

    async function serialSession(ctx, host, port, options) {
        await Promise.all([...serialSessions.values()].map(other => other('Closed')));
        if (closed(host)) return;
        await port.open(options);
        if (closed(host)) return port.close();
        const setting = `${options.baudRate} baud, ${options.dataBits}${options.parity[0].toUpperCase()}${options.stopBits}`;
        const status = note(`Open at ${setting}`);
        const screen = h('pre', { class: 'wide' });
        const lines = note();
        const asHex = h('input', { type: 'checkbox' });
        const input = h('input', { type: 'text', class: 'hw-grow', placeholder: 'Text to send', 'aria-label': 'Text to send', autocapitalize: 'none', autocomplete: 'off', spellcheck: 'false' });
        const ending = select([['\r\n', 'CR LF'], ['\n', 'LF'], ['\r', 'CR'], ['', 'no line end']], '\r\n', 'Line end');
        const decoder = new TextDecoder();
        let pending = '';
        let drawing = 0;
        let received = 0;
        let sent = 0;
        let reader = null;
        let writer = null;
        let closing = null;
        let running = true;

        function draw() {
            drawing = 0;
            // A colour code can be cut in two by a chunk boundary; its first half waits for the next chunk.
            const rest = asHex.checked ? '' : pending.match(ANSI_START)?.[0] ?? '';
            const atEnd = screen.scrollTop + screen.clientHeight >= screen.scrollHeight - 30;
            screen.textContent = (screen.textContent + pending.slice(0, pending.length - rest.length).replace(ANSI, '').replaceAll('\r\n', '\n')).slice(-20000);
            pending = rest;
            if (atEnd) screen.scrollTop = screen.scrollHeight;
            status.textContent = `Open at ${setting}, ${received} bytes in, ${sent} bytes out`;
        }
        const show = text => {
            pending += text;
            drawing ||= setTimeout(draw, 60);
        };

        async function readLoop() {
            // Framing and overrun errors end one stream and the port offers a fresh one; after an unplug there is none.
            while (running && port.readable) {
                reader = port.readable.getReader();
                try {
                    for (;;) {
                        const { value, done } = await reader.read();
                        if (done) break;
                        if (!received) ctx.prove(`Port open at ${setting}, first ${plural(value.length, 'byte')} received`);
                        received += value.length;
                        show(asHex.checked ? `${hexOf(value)} ` : decoder.decode(value, { stream: true }));
                    }
                } catch (err) {
                    if (running) show(`\n[${err.name}]\n`);
                } finally {
                    reader.releaseLock();
                }
            }
            if (running) end('The port is gone');
        }

        function end(text) {
            return closing ??= (async () => {
                running = false;
                freeze(panel);
                await reader?.cancel().catch(() => {});
                await loop;
                // With flow control a write waits as long as the other side says "not ready", and holds the port open.
                const held = writer;
                if (held) {
                    ctx.line('The other side did not take the last text, the rest of it is dropped', 'warn');
                    await within(1000, held.abort());
                    held.releaseLock();
                }
                // Unplugged, the port is closed already and says so with an error; its streams are gone then.
                const failure = await within(5000, port.close().then(() => null, err => err), new Error('no answer within 5 s'));
                const open = failure && (port.readable || port.writable);
                serialSessions.delete(port);
                clearTimeout(drawing);
                draw();
                status.textContent = `${open ? 'Still open' : text}. ${received} bytes in, ${sent} bytes out`;
                if (open) ctx.line(`The port could not be closed: ${failure.message}. Reload the page to free it.`, 'error');
                else if (received) ctx.prove(`${received} bytes received and ${sent} sent at ${setting}, port closed again`);
                return !open;
            })();
        }

        const write = async () => {
            const data = new TextEncoder().encode(input.value + ending.value);
            writer = port.writable.getWriter();
            try { await writer.write(data); } catch (err) {
                if (closing) return;
                throw err;
            } finally {
                writer.releaseLock();
                writer = null;
            }
            sent += data.length;
            input.value = '';
            show('');
        };
        const sendButton = ctx.button('Send', write, 'primary');
        input.addEventListener('keydown', e => { if (e.key === 'Enter') sendButton.click(); });

        const readLines = async () => {
            const s = await port.getSignals();
            lines.textContent = `Input lines: CTS ${s.clearToSend ? 'on' : 'off'}, DSR ${s.dataSetReady ? 'on' : 'off'}, DCD ${s.dataCarrierDetect ? 'on' : 'off'}, RI ${s.ringIndicator ? 'on' : 'off'}`;
        };
        const line = (name, key) => h('span', { class: 'hw-panel', style: 'flex-basis:auto' }, name, ...[['on', true], ['off', false]].map(([text, value]) =>
            ctx.button(text, async () => { await port.setSignals({ [key]: value }); ctx.line(`${name} set to ${text}`); })));

        const panel = h('div', { class: 'hw-panel hw-card' },
            h('p', { class: 'hw-title' }, portName(port)), status, screen,
            input, ending, sendButton,
            check(asHex, 'Show as hex'),
            ctx.button('Clear', () => { screen.textContent = ''; }),
            ctx.button('Read input lines', readLines),
            line('DTR', 'dataTerminalReady'), line('RTS', 'requestToSend'),
            ctx.button('Close port', async () => { if (await end('Closed')) ctx.line('Port closed'); }), lines);
        host.replaceChildren(panel);
        serialSessions.set(port, end);
        const loop = readLoop();
        ctx.line(`Port open at ${setting}`, 'success');
        await readLines().then(() => ctx.prove(`Port open at ${setting}, control lines read`), () => { lines.textContent = 'This port does not report its control lines.'; });
    }

    Lab.register({
        id: 'web-serial',
        group: 'hardware',
        stop: stopRow,
        title: 'Serial port',
        what: 'A terminal for boards such as ESP32 and Arduino, for printers, GPS receivers and anything else with a serial port or adapter.',
        where: 'Chrome and Edge on desktop, Firefox on desktop from 151. Chrome on Android: Bluetooth ports, USB ports only on phones that provide them.',
        docs: `${MDN}Web_Serial_API`,
        support: () => 'serial' in navigator ? 'ready' : 'no',
        init: ctx => {
            if (!('serial' in navigator)) return;
            navigator.serial.addEventListener('connect', () => {
                ctx.line('A port you allowed appeared');
                serialLists.forEach(l => l.update());
            });
            navigator.serial.addEventListener('disconnect', ({ target }) => {
                ctx.line('A port you allowed went away', 'warn');
                serialSessions.get(target)?.('Unplugged');
                serialLists.forEach(l => l.update());
            });
        },
        render: ctx => {
            if (!('serial' in navigator)) return [];
            const host = h('div', { class: 'hw-panel' });
            const rates = h('datalist', { id: 'hw-rates' }, ...[300, 1200, 2400, 4800, 9600, 19200, 38400, 57600, 74880, 115200, 230400, 460800, 921600].map(r => h('option', { value: String(r) })));
            const baud = h('input', { type: 'number', class: 'hw-short', value: '115200', min: '1', list: 'hw-rates' });
            const dataBits = select([[8], [7]], 8);
            const parity = select([['none'], ['even'], ['odd']], 'none');
            const stopBits = select([[1], [2]], 1);
            const flowControl = select([['none'], ['hardware']], 'none');
            const open = port => serialSession(ctx, host, port, {
                baudRate: Number(baud.value), dataBits: Number(dataBits.value), stopBits: Number(stopBits.value), parity: parity.value, flowControl: flowControl.value
            }).catch(err => {
                if (err.name !== 'NetworkError') throw err;
                throw new Error(`The port could not be opened. Another program may hold it${LINUX ? ', or your user is missing in the group “dialout” (“uucp” on Arch)' : ''}.`);
            });
            onClose(ctx, () => Promise.all([...serialSessions.values()].map(end => end('Closed'))));
            const known = remembered(ctx, () => navigator.serial.getPorts(), portName, open);
            serialLists.add(known);
            return [
                h('div', { class: 'hw-panel' }, label('Baud', baud), rates, label('Data bits', dataBits), label('Parity', parity), label('Stop bits', stopBits), label('Flow control', flowControl)),
                ctx.button('Choose a port', async () => {
                    const port = await choose(ctx, () => navigator.serial.requestPort());
                    if (!port) return;
                    known.update();
                    await open(port);
                }, 'primary'),
                note('ESP32 boards log at 115200 baud. Many boards wire DTR and RTS to reset and boot, so opening the port or switching these lines can restart them.'),
                known.node, host
            ];
        }
    });

    // ---- NFC
    const nfcError = err => {
        if (err.name === 'NotSupportedError') return new Error('This phone has no NFC, or it is not compatible');
        if (err.name === 'NotReadableError') return new Error('NFC is switched off in the Android settings');
        if (err.name === 'NetworkError') return new Error('The tag moved away too early, or it is locked or too small');
        return err;
    };

    function recordText(record, depth = 0) {
        const pad = '  '.repeat(depth);
        const { recordType: type, mediaType, data } = record;
        const size = data ? data.byteLength : 0;
        const nested = () => { try { return record.toRecords() ?? []; } catch { return []; } };
        if (type === 'text') return `${pad}text (${list([record.lang, record.encoding])}): ${new TextDecoder(record.encoding || 'utf-8').decode(data)}`;
        if (type === 'url' || type === 'absolute-url') return `${pad}${type}: ${new TextDecoder().decode(data)}`;
        if (type === 'mime' && /^text\/|json/.test(mediaType)) return `${pad}${mediaType}: ${new TextDecoder().decode(data)}`;
        if (type === 'smart-poster') return [`${pad}smart poster`, ...nested().map(r => recordText(r, depth + 1))].join('\n');
        if (type === 'empty') return `${pad}empty record`;
        return `${pad}${type === 'mime' ? mediaType : type}, ${plural(size, 'byte')}${size ? `: ${hexOf(data).slice(0, 180)}` : ''}`;
    }

    Lab.register({
        id: 'web-nfc',
        group: 'hardware',
        stop: stopRow,
        title: 'NFC tags',
        what: 'Reads what is stored on a tag you hold against the phone, and writes a text or an address to it.',
        where: 'Chrome and Edge on Android phones with NFC.',
        docs: `${MDN}Web_NFC_API`,
        support: async () => !('NDEFReader' in window) ? 'no' : await denied('nfc') ? blocked('NFC') : 'ready',
        render: ctx => {
            if (!('NDEFReader' in window)) return [];
            const found = feed(40);
            const status = note();
            let current = null;

            // One operation at a time: whatever waits for a tag is cancelled before the next one starts.
            async function waiting(text, start, seconds = 0) {
                current?.abort();
                const mine = current = new AbortController();
                cancel.hidden = false;
                const until = performance.now() + seconds * 1000;
                const tick = () => {
                    const left = Math.ceil((until - performance.now()) / 1000);
                    if (seconds && left <= 0) return idle('Time is up, no tag is touched any more.');
                    status.textContent = seconds ? `${text} Off again in ${left} s.` : text;
                };
                tick();
                const timer = seconds && setInterval(tick, 250);
                try { return await start(mine.signal, mine); } catch (err) {
                    if (mine.signal.aborted) return undefined;
                    throw nfcError(err);
                } finally {
                    clearInterval(timer);
                    if (current === mine && !mine.scanning) idle();
                }
            }
            function idle(text = '') {
                current?.abort();
                current = null;
                cancel.hidden = true;
                status.textContent = text;
            }
            const cancel = ctx.button('Stop', () => { idle('Stopped'); });
            cancel.hidden = true;
            onClose(ctx, () => { idle(); lockArea.replaceChildren(); });

            let tags = 0;
            const scan = ctx.button('Read tags', () => waiting('Hold a tag against the back of the phone.', async (signal, mine) => {
                const reader = new NDEFReader();
                reader.addEventListener('reading', ({ message, serialNumber }) => {
                    tags++;
                    found.add(`Tag ${serialNumber || 'without a serial number'}\n${message.records.map(r => recordText(r)).join('\n') || 'no records'}`);
                    const kinds = [...new Set(message.records.map(r => r.recordType).filter(t => !t.includes(':')))].join(', ');
                    ctx.prove(`${plural(tags, 'tag')} read, the last with ${plural(message.records.length, 'record')}${kinds ? ` (${kinds})` : ''}`);
                }, { signal });
                reader.addEventListener('readingerror', () => ctx.line('There is a tag, but it holds no NDEF data the browser can read', 'warn'), { signal });
                await reader.scan({ signal });
                mine.scanning = true;
            }), 'primary');

            const kind = select([['text', 'Text'], ['url', 'Address']], 'text', 'Kind of record');
            const content = h('input', { type: 'text', class: 'hw-grow', placeholder: 'What to write', 'aria-label': 'What to write' });
            const keep = h('input', { type: 'checkbox', checked: true });
            const write = ctx.button('Write to a tag', async () => {
                if (!content.value.trim()) throw new Error('Type something to write first');
                const data = kind.value === 'url' ? new URL(content.value).href : content.value;
                const record = { recordType: kind.value, data, ...(kind.value === 'text' && { lang: navigator.language }) };
                const done = await waiting('Hold the tag you want to write against the phone.', async signal => {
                    await new NDEFReader().write({ records: [record] }, { overwrite: !keep.checked, signal });
                    return true;
                });
                if (!done) return;
                const size = new TextEncoder().encode(data).length;
                ctx.line('Written. Read the tag to check.', 'success');
                ctx.prove(`${kind.value === 'url' ? 'Address' : 'Text'} record of ${plural(size, 'byte')} written to a tag`);
            });

            const lockArea = h('div', { class: 'hw-panel' });
            const lock = NDEFReader.prototype.makeReadOnly && ctx.button('Lock a tag', () => {
                lockArea.replaceChildren(
                    h('p', { class: 'line error' }, 'This is permanent. A locked tag can never be written or unlocked again, by nobody.'),
                    ctx.button('Lock the next tag forever', async () => {
                        lockArea.replaceChildren();
                        const done = await waiting('The next tag you hold against the phone will be locked for good.', async signal => {
                            await new NDEFReader().makeReadOnly({ signal });
                            return true;
                        }, 30);
                        if (!done) return;
                        ctx.line('The tag is read-only from now on', 'success');
                        ctx.prove('One tag made permanently read-only');
                    }, 'danger'),
                    ctx.button('Keep it writable', () => lockArea.replaceChildren()));
            }, 'danger');

            return [
                scan, cancel, status, found.node,
                h('div', { class: 'hw-panel' }, kind, content, write),
                check(keep, 'Refuse tags that already hold something'),
                lock, lockArea
            ].filter(Boolean);
        }
    });

    // ---- MIDI
    const NOTES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
    const noteName = n => `${NOTES[n % 12]}${Math.floor(n / 12) - 1}`;
    function midiText([status, a = 0, b = 0]) {
        const channel = `ch ${(status & 15) + 1}`;
        switch (status >> 4) {
            case 8: return `${channel}  ${noteName(a)} off`;
            case 9: return `${channel}  ${noteName(a)} ${b ? `on, velocity ${b}` : 'off'}`;
            case 10: return `${channel}  ${noteName(a)} pressure ${b}`;
            case 11: return `${channel}  controller ${a} = ${b}`;
            case 12: return `${channel}  program ${a + 1}`;
            case 13: return `${channel}  pressure ${a}`;
            case 14: return `${channel}  pitch bend ${(b << 7 | a) - 8192}`;
            default: return `system 0x${hex(status)}`;
        }
    }

    // ALSA on Linux offers a port that only returns what is sent to it, with or without an instrument.
    const loopback = port => /^Midi Through/i.test(port.name ?? '');

    Lab.register({
        id: 'web-midi',
        group: 'hardware',
        stop: stopRow,
        title: 'MIDI instruments',
        what: 'Shows what a connected keyboard, pad or controller sends, lets you hear it through a small built-in synth, and plays a note on an instrument.',
        where: 'Chrome and Edge on desktop and Android; Firefox on desktop after installing the add-on it offers. Not Safari.',
        docs: `${MDN}Web_MIDI_API`,
        support: async () => !('requestMIDIAccess' in navigator) ? 'no' : await denied('midi') ? blocked('MIDI') : 'ready',
        render: ctx => {
            if (!('requestMIDIAccess' in navigator)) return [];
            const ports = h('div', { class: 'wide' });
            const messages = feed(40);
            const audible = h('input', { type: 'checkbox', checked: true });
            const voices = new Map();
            let access = null;
            let audio = null;
            let count = 0;
            let listed = '';
            const connected = () => [...access.inputs.values(), ...access.outputs.values()].filter(p => p.state === 'connected');
            const instruments = type => connected().filter(p => p.type === type && !loopback(p)).length;
            const counts = () => `${plural(instruments('input'), 'input')}, ${plural(instruments('output'), 'output')}`;

            function sound(note, velocity) {
                audio ??= new AudioContext();
                voices.get(note)?.stop(audio.currentTime + .15);
                voices.delete(note);
                if (!velocity) return;
                const tone = new OscillatorNode(audio, { type: 'triangle', frequency: 440 * 2 ** ((note - 69) / 12) });
                const volume = new GainNode(audio, { gain: velocity / 127 * .2 });
                tone.connect(volume).connect(audio.destination);
                tone.start();
                voices.set(note, tone);
            }
            function onMessage({ data }, input) {
                // Clock and active sensing arrive many times a second and say nothing about what was played.
                if (!data?.length || data[0] >= 0xF8) return;
                messages.add(midiText(data));
                if (!loopback(input) && ++count === 1) ctx.prove(`First MIDI message received; ${counts()}`);
                const type = data[0] >> 4;
                if (audible.checked && (type === 8 || type === 9)) sound(data[1], type === 9 ? data[2] : 0);
            }
            const play = output => {
                // Both messages carry a time, so the note ends even if this page is busy.
                output.send([0x90, 60, 90]);
                output.send([0x80, 60, 0], performance.now() + 600);
                if (loopback(output)) return ctx.line('Sent to the system’s own loop, which only returns it to this page. That is no instrument.', 'warn');
                ctx.confirm('Did the instrument play a C?', 'Note C4 sent to a MIDI output');
            };
            function draw() {
                const all = connected();
                listed = portList();
                for (const input of access.inputs.values()) input.onmidimessage = e => onMessage(e, input);
                ports.replaceChildren(...(all.length ? all.map(port => h('div', { class: 'hw-row' },
                    h('span', {}, `${list([port.manufacturer, port.name]) || 'Unnamed port'} `, h('small', {}, loopback(port) ? `${port.type}, loop inside the system` : port.type)),
                    port.type === 'output' && ctx.button('Play a C', () => play(port)))) : [note('Nothing connected. Plug an instrument in, it shows up here.')]));
            }
            const portList = () => connected().map(p => `${p.type} ${p.id}`).sort().join('\n');
            function onState({ port }) {
                // Opening an input fires statechange as well. A replugged port comes back already open, so only the list tells.
                if (portList() === listed) return;
                ctx.line(`A MIDI ${port.type} ${port.state === 'connected' ? 'appeared' : 'went away'}`);
                draw();
            }
            function stop() {
                access.removeEventListener('statechange', onState);
                for (const port of [...access.inputs.values(), ...access.outputs.values()]) {
                    port.onmidimessage = null;
                    port.close().catch(() => {});
                }
                audio?.close();
                access = audio = null;
                voices.clear();
                ports.replaceChildren();
                button.textContent = 'Connect MIDI';
                if (count) ctx.prove(`${plural(count, 'MIDI message')} received`);
                count = 0;
            }
            onClose(ctx, () => { if (access) stop(); });
            const button = ctx.button('Connect MIDI', async () => {
                if (access) return stop();
                try { access = await navigator.requestMIDIAccess({ sysex: false }); } catch (err) {
                    throw err.name === 'NotAllowedError' || err.name === 'SecurityError' ? new Error('MIDI access was refused') : err;
                }
                if (closed(ports)) { access = null; return; }
                access.addEventListener('statechange', onState);
                draw();
                button.textContent = 'Disconnect';
                ctx.line(counts());
            }, 'primary');
            return [button, check(audible, 'Play incoming notes here'), ports, messages.node];
        }
    });

    // ---- Gamepad
    const BUTTONS = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'Back', 'Start', 'L3', 'R3', '↑', '↓', '←', '→', 'Home'];

    Lab.register({
        id: 'gamepad',
        group: 'hardware',
        stop: stopRow,
        title: 'Game controller',
        what: 'Shows sticks, triggers and buttons live and makes the controller rumble.',
        where: 'All browsers. Rumble: Chrome, Edge, Safari on macOS.',
        docs: `${MDN}Gamepad_API/Using_the_Gamepad_API`,
        support: () => 'getGamepads' in navigator ? 'ready' : 'no',
        render: ctx => {
            if (!('getGamepads' in navigator)) return [];
            const host = h('div', { class: 'hw-panel' });
            const cards = new Map();
            let frame = 0;
            let running = false;
            const pressed = new Set();
            let farthest = 0;

            function card(pad) {
                const sticks = [];
                for (let i = 0; i + 1 < pad.axes.length; i += 2) sticks.push(h('i'));
                const buttons = pad.buttons.map((_, i) => h('span', {}, pad.mapping === 'standard' ? BUTTONS[i] ?? i : i));
                const values = note();
                const effects = pad.vibrationActuator?.effects ?? (pad.vibrationActuator ? ['dual-rumble'] : []);
                const names = { 'dual-rumble': 'Rumble', 'trigger-rumble': 'Rumble in the triggers' };
                const rumble = effects.filter(e => names[e]).map(effect => ctx.button(names[effect], async () => {
                    const result = await navigator.getGamepads()[pad.index].vibrationActuator.playEffect(effect, {
                        duration: 600, strongMagnitude: 1, weakMagnitude: .6, leftTrigger: 1, rightTrigger: 1
                    });
                    if (result !== 'complete') throw new Error(`The browser answered “${result}”`);
                    ctx.confirm('Did the controller rumble?', `${effect} played for 600 ms`);
                }));
                const node = h('div', { class: 'hw-panel hw-card' },
                    h('p', { class: 'hw-title' }, pad.id),
                    ...sticks.map(dot => h('div', { class: 'hw-stick' }, dot)),
                    h('div', { class: 'hw-pad' }, ...buttons), values,
                    ...(rumble.length ? rumble : [note('This browser offers no rumble for this controller.')]));
                host.append(node);
                return { node, sticks, buttons, values };
            }
            function draw() {
                frame = requestAnimationFrame(draw);
                const pads = [...navigator.getGamepads()].filter(p => p?.connected);
                for (const [index, c] of cards) {
                    if (pads.some(p => p.index === index)) continue;
                    c.node.remove();
                    cards.delete(index);
                    ctx.line('Controller disconnected', 'warn');
                }
                for (const pad of pads) {
                    if (!cards.has(pad.index)) cards.set(pad.index, card(pad));
                    const c = cards.get(pad.index);
                    c.sticks.forEach((dot, i) => { dot.style.transform = `translate(${pad.axes[i * 2] * 33}px, ${pad.axes[i * 2 + 1] * 33}px)`; });
                    pad.buttons.forEach((b, i) => {
                        c.buttons[i]?.classList.toggle('on', b.pressed || b.value > .1);
                        if (b.pressed && !pressed.has(i)) {
                            pressed.add(i);
                            if (pressed.size === 1) ctx.prove(`Button press seen on a controller with ${plural(pad.buttons.length, 'button')} and ${pad.axes.length} axes`);
                        }
                    });
                    farthest = Math.max(farthest, ...pad.axes.map(Math.abs));
                    c.values.textContent = `Axes ${pad.axes.map(a => a.toFixed(2)).join(' ')}`;
                }
                hint.hidden = pads.length > 0;
            }
            const hint = note('Connect a controller by cable or Bluetooth and press any button: the browser hides it until then.');
            hint.hidden = true;
            onClose(ctx, () => { if (running) toggle(); });
            const button = ctx.button('Watch controllers', () => toggle(), 'primary');
            function toggle() {
                running = !running;
                button.textContent = running ? 'Stop' : 'Watch controllers';
                if (running) return draw();
                cancelAnimationFrame(frame);
                for (const pad of navigator.getGamepads()) pad?.vibrationActuator?.reset?.()?.catch(() => {});
                cards.clear();
                host.replaceChildren();
                hint.hidden = true;
                if (pressed.size) ctx.prove(`${plural(pressed.size, 'different button')} pressed, sticks moved up to ${Math.round(farthest * 100)} %`);
                pressed.clear();
                farthest = 0;
            }
            return [button, hint, host];
        }
    });

    // ---- battery
    // Without a battery, or when the system does not tell, the spec has the browser report exactly this.
    const unknownBattery = b => b.level === 1 && b.charging && b.chargingTime === 0 && b.dischargingTime === Infinity;

    Lab.register({
        id: 'battery',
        group: 'hardware',
        stop: stopRow,
        title: 'Battery status',
        what: 'Level, charger and remaining time of this device, updated when they change.',
        where: 'Chrome and Edge. Firefox and Safari left it out for privacy.',
        docs: `${MDN}Battery_Status_API`,
        support: async () => {
            if (!('getBattery' in navigator)) return 'no';
            const battery = await within(2000, navigator.getBattery(), null);
            return battery && unknownBattery(battery) ? ['ready', 'Reported as full and charging, with no time left to charge. That is also what a computer without a battery reports.'] : 'ready';
        },
        render: ctx => {
            if (!('getBattery' in navigator)) return [];
            const value = h('span', { class: 'hw-big' });
            const text = note();
            const minutes = s => s === Infinity ? 'unknown' : `${Math.floor(s / 3600)} h ${Math.round(s % 3600 / 60)} min`;
            const events = ['levelchange', 'chargingchange', 'chargingtimechange', 'dischargingtimechange'];
            let battery = null;
            const show = () => {
                value.textContent = `${Math.round(battery.level * 100)} %`;
                text.textContent = battery.charging ? `On the charger, full in: ${minutes(battery.chargingTime)}` : `On battery, empty in: ${minutes(battery.dischargingTime)}`;
            };
            const changed = ({ type }) => {
                show();
                ctx.prove(`${type} event: ${Math.round(battery.level * 100)} %, ${battery.charging ? 'charging' : 'discharging'}`);
            };
            const stop = () => {
                events.forEach(e => battery?.removeEventListener(e, changed));
                battery = null;
                button.textContent = 'Watch the battery';
            };
            onClose(ctx, stop);
            const button = ctx.button('Watch the battery', async () => {
                if (battery) return stop();
                battery = await navigator.getBattery();
                events.forEach(e => battery.addEventListener(e, changed));
                button.textContent = 'Stop';
                show();
                if (unknownBattery(battery)) return ctx.line('These values may only mean “no battery”. Plug or unplug the charger: a change is the proof.', 'warn');
                ctx.prove(`${Math.round(battery.level * 100)} %, ${battery.charging ? 'charging' : 'discharging'}`);
                ctx.line('Plug or unplug the charger to see an event');
            }, 'primary');
            return [button, value, text];
        }
    });

    // ---- pen, touch
    Lab.register({
        id: 'pen',
        group: 'hardware',
        title: 'Pen, touch and pressure',
        what: 'A drawing area that uses everything a pointer reports: pressure as line width, tilt, rotation, and the positions in between two frames.',
        where: 'All browsers. Pressure and tilt need a pen or a touchscreen that measures them.',
        docs: `${MDN}Pointer_events`,
        support: () => 'PointerEvent' in window ? 'ready' : 'no',
        render: ctx => {
            const canvas = h('canvas', { class: 'hw-ink', 'aria-label': 'Drawing area' });
            const info = note('Draw here with a pen, a finger or the mouse.');
            const g = canvas.getContext('2d');
            const last = new Map();
            let stats = null;
            let ink = null;
            let sized = 0;

            function size() {
                const { width, height } = canvas.getBoundingClientRect();
                if (width === sized) return;
                sized = width;
                canvas.width = Math.round(width * devicePixelRatio);
                canvas.height = Math.round(height * devicePixelRatio);
                g.scale(devicePixelRatio, devicePixelRatio);
                g.lineCap = 'round';
                g.strokeStyle = '#f97316';
            }
            const width = e => e.pointerType === 'mouse' ? 3 : 1 + e.pressure * 14;
            const point = e => {
                const box = canvas.getBoundingClientRect();
                return [e.clientX - box.left, e.clientY - box.top];
            };
            function stroke(e) {
                const to = point(e);
                const from = last.get(e.pointerId) ?? to;
                g.lineWidth = width(e);
                g.beginPath();
                g.moveTo(...from);
                g.lineTo(...to);
                g.stroke();
                last.set(e.pointerId, to);
            }
            canvas.addEventListener('pointerdown', e => {
                size();
                canvas.setPointerCapture(e.pointerId);
                stats ??= { type: e.pointerType, moves: 0, points: 0, pressures: new Set(), tilt: 0, most: 0 };
                last.set(e.pointerId, point(e));
                stats.most = Math.max(stats.most, last.size);
                stroke(e);
            });
            canvas.addEventListener('pointermove', e => {
                if (!last.has(e.pointerId)) return;
                // Firefox on Android always returns an empty list here.
                const between = e.getCoalescedEvents?.() ?? [];
                const points = between.length ? between : [e];
                points.forEach(stroke);
                // Lets the system draw the newest bit of the line itself, ahead of the page.
                if (e.isTrusted) ink?.updateInkTrailStartPoint(e, { color: '#f97316', diameter: Math.max(width(e), 1) });
                stats.moves++;
                stats.points += points.length;
                points.forEach(p => stats.pressures.add(p.pressure.toFixed(3)));
                stats.tilt = Math.max(stats.tilt, Math.abs(e.tiltX), Math.abs(e.tiltY));
                info.textContent = list([e.pointerType, `pressure ${e.pressure.toFixed(2)}`, `tilt ${e.tiltX}° / ${e.tiltY}°`, e.twist && `rotation ${e.twist}°`,
                    `contact ${e.width.toFixed(0)} × ${e.height.toFixed(0)} px`, `${last.size} down`, `${between.length || 1} positions in this event`, e.getPredictedEvents && `${e.getPredictedEvents().length} predicted`]);
            });
            const up = e => {
                if (!last.delete(e.pointerId) || last.size || !stats) return;
                if (stats.type === 'mouse') info.textContent = 'The mouse draws too, but has no pressure and no tilt. A pen or a finger is the proof.';
                else if (stats.moves > 5) {
                    ctx.prove(list([`${stats.type}: ${stats.points} positions in ${stats.moves} events`, plural(stats.pressures.size, 'pressure level'),
                        stats.tilt && `tilt up to ${stats.tilt}°`, stats.most > 1 && `${stats.most} fingers at once`]));
                }
                stats = null;
            };
            canvas.addEventListener('pointerup', up);
            canvas.addEventListener('pointercancel', up);
            navigator.ink?.requestPresenter({ presentationArea: canvas }).then(p => { ink = p; }, () => {});
            return [canvas, info, ctx.button('Clear', () => { g.clearRect(0, 0, canvas.width, canvas.height); })];
        }
    });

    // ---- raw mouse
    Lab.register({
        id: 'raw-mouse',
        group: 'hardware',
        stop: stopRow,
        title: 'Raw mouse input',
        what: 'Locks the pointer to this row and measures the mouse itself: pure movement without the system’s acceleration, and how often it reports.',
        where: 'Desktop browsers and Chrome on Android with a mouse. Without acceleration: Windows, macOS, ChromeOS; not Chrome on Linux.',
        docs: `${MDN}Pointer_Lock_API`,
        support: () => 'requestPointerLock' in Element.prototype ? 'ready' : 'no',
        render: ctx => {
            if (!('requestPointerLock' in Element.prototype)) return [];
            const area = h('div', { class: 'hw-mouse' }, 'Lock the pointer, then move the mouse in circles');
            let raw = false;
            let run = null;
            const event = 'onpointerrawupdate' in window ? 'pointerrawupdate' : 'pointermove';
            function onMove(e) {
                const all = e.getCoalescedEvents?.() ?? [];
                for (const p of all.length ? all : [e]) {
                    if (p.timeStamp > run.last) run.gaps.push(p.timeStamp - run.last);
                    run.last = p.timeStamp;
                    run.count++;
                    run.distance += Math.hypot(p.movementX, p.movementY);
                }
                const gaps = run.gaps.slice(-200).sort((a, b) => a - b);
                run.rate = Math.round(1000 / (gaps[gaps.length >> 1] || Infinity));
                area.textContent = `${run.count} movements, ${Math.round(run.distance)} counts, about ${run.rate} per second. Click or press Esc to stop.`;
            }
            document.addEventListener('pointerlockchange', () => {
                if (document.pointerLockElement === area) {
                    run = { count: 0, distance: 0, last: performance.now(), gaps: [], rate: 0 };
                    area.textContent = 'Move the mouse. Click or press Esc to stop.';
                    area.addEventListener(event, onMove);
                } else if (run) {
                    area.removeEventListener(event, onMove);
                    const text = `${run.count} movements at about ${run.rate} per second`;
                    if (run.count > 5 && raw) ctx.prove(`${text}, without the system’s acceleration`);
                    area.textContent = run.count > 5 && !raw ? `${text}, but with the system’s acceleration` : 'Pointer free again';
                    run = null;
                }
            });
            area.addEventListener('pointerdown', () => { if (run) document.exitPointerLock(); });
            onClose(ctx, () => { if (run) document.exitPointerLock(); });
            return [ctx.button('Lock the pointer', async () => {
                raw = false;
                // A browser without the option ignores it silently. Only one that knows it reads it.
                const options = { get unadjustedMovement() { return raw = true; } };
                try { await area.requestPointerLock(options); } catch (err) {
                    if (err.name !== 'NotSupportedError') throw err;
                    raw = false;
                    await area.requestPointerLock();
                }
                if (!raw) ctx.line('Movement without acceleration is not offered here, showing the normal one', 'warn');
            }, 'primary'), area];
        }
    });

    // ---- keyboard layout
    Lab.register({
        id: 'keyboard-map',
        group: 'hardware',
        stop: stopRow,
        title: 'Keyboard layout',
        what: 'Finds out what is printed on the keys, so that a page can say “press Z” and mean the right one on a German keyboard.',
        where: 'Chrome and Edge, with a physical keyboard.',
        docs: `${MDN}Keyboard_API`,
        support: () => 'getLayoutMap' in (navigator.keyboard ?? {}) ? 'ready' : 'no',
        render: ctx => {
            if (!('getLayoutMap' in (navigator.keyboard ?? {}))) return [];
            const keys = h('div', { class: 'hw-pad' });
            const pressed = note();
            let map = null;
            const onKey = e => {
                pressed.textContent = `Position ${e.code}, printed “${map.get(e.code) ?? 'not listed'}”`;
                keys.querySelectorAll('span').forEach(s => s.classList.toggle('on', s.dataset.code === e.code));
            };
            const stop = () => {
                removeEventListener('keydown', onKey);
                map = null;
                keys.replaceChildren();
                pressed.textContent = '';
                button.textContent = 'Read the layout';
            };
            onClose(ctx, stop);
            const button = ctx.button('Read the layout', async () => {
                if (map) return stop();
                const found = await navigator.keyboard.getLayoutMap();
                if (!found.size) throw new Error('The browser returned an empty layout. Is a keyboard connected?');
                map = found;
                button.textContent = 'Stop';
                const row = ['KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY', 'KeyU', 'KeyI', 'KeyO', 'KeyP', 'BracketLeft', 'KeyA', 'Semicolon', 'Quote', 'KeyZ'];
                keys.replaceChildren(...row.map(code => h('span', { dataset: { code } }, map.get(code) ?? '?')));
                const top = ['KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY'].map(code => map.get(code) ?? '?').join('').toUpperCase();
                addEventListener('keydown', onKey);
                pressed.textContent = 'Press a key';
                ctx.prove(`${map.size} keys mapped, top row reads ${top}`);
            }, 'primary');
            return [button, keys, pressed];
        }
    });
})();

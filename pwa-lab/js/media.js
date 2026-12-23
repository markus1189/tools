// Group "media": camera, sound, graphics. Contract: docs/pwa-lab.md.
// Pictures, sound, transcripts and device names stay in nodes built here; ctx.line() and ctx.prove() get sizes and counts only.
(() => {
    const { h, WEB } = Lab;
    const MDN = 'https://developer.mozilla.org/en-US/docs/Web/API/';
    const HOST = location.host || 'this page';
    const ANDROID = /Android/.test(navigator.userAgent);
    const devices = navigator.mediaDevices;
    const plural = (n, word) => `${n.toLocaleString('en')} ${word}${n === 1 ? '' : 's'}`;
    const list = items => items.filter(Boolean).join(', ');
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
    const kilobytes = n => n < 1e6 ? `${Math.max(1, Math.round(n / 1000))} kB` : `${(n / 1e6).toFixed(1)} MB`;

    Lab.css(`
        .md-note { color: var(--muted); font-size: .9rem; }
        .demo video.md-video, .demo canvas.md-video, .demo img.md-video { display: block; width: 100%; max-height: 420px; object-fit: contain; background: #000; flex-basis: 100%; }
        .demo audio { width: 100%; }
        .md-panel { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; flex-basis: 100%; min-width: 0; }
        .md-panel:empty { display: none; }
        .md-panel label { display: inline-flex; align-items: center; gap: 8px; }
        .md-panel input[type=range] { width: 130px; accent-color: var(--accent); }
        .md-panel select { max-width: 100%; min-width: 0; }
        .md-wave { width: 100%; height: 90px; flex-basis: 100%; background: var(--raised); }
        .md-table { flex-basis: 100%; border-collapse: collapse; font-size: .85rem; }
        .md-table th { text-align: left; font-weight: 500; color: var(--muted); }
        .md-table td, .md-table th { padding: 5px 8px 5px 0; border-top: 1px solid var(--border); }
        .md-text { flex-basis: 100%; min-height: 3em; }
        .md-text i { color: var(--muted); }
        .md-text mark { background: var(--accent); color: #1a0a00; border-radius: 3px; }
        .md-ask { color: #e5e5e5; background-color: #1e1e1e; border: 1px solid #f97316; border-radius: 10px; padding: 10px 14px; font-size: 16px; }
        .md-second { position: fixed; inset: 0; z-index: 100; background: #0a0a0a; color: #e5e5e5; display: grid; place-content: center; text-align: center; gap: 24px; padding: 5vmin; }
        .md-second b { font: 600 14vmin/1 var(--mono); color: #f97316; }
        .md-second p { font-size: 6vmin; overflow-wrap: anywhere; }
    `);

    // ---- helpers
    const note = (...content) => h('p', { class: 'md-note' }, ...content);
    const label = (text, control) => h('label', {}, text, control);
    const check = (box, text) => h('label', {}, box, text);
    const select = (options, value, name) => h('select', { 'aria-label': name }, ...options.map(([v, text]) => h('option', { value: String(v), selected: v === value }, text ?? String(v))));
    const videoNode = () => h('video', { class: 'md-video', playsinline: true, muted: true, autoplay: true, hidden: true });
    const stopTracks = stream => stream?.getTracks().forEach(track => track.stop());
    const within = (ms, promise, fallback) => Promise.race([
        Promise.resolve(promise).catch(() => fallback),
        new Promise(resolve => setTimeout(resolve, ms, fallback))
    ]);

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
    const captureState = async (name, what) => !devices?.getUserMedia ? 'no' : await denied(name) ? blocked(what) : 'ready';

    // getUserMedia names the cause in its error name only.
    async function capture(constraints) {
        try { return await devices.getUserMedia(constraints); } catch (err) {
            if (err.name === 'NotFoundError') throw new Error('No matching camera or microphone found');
            if (err.name === 'NotReadableError') throw new Error('The device is in use by another program, or the system keeps it closed');
            if (err.name === 'NotAllowedError') throw new Error('Access was refused, by you or by the system settings');
            throw err;
        }
    }

    // Lab calls stop() as a method of the feature; render() leaves here what has to end when the row is closed.
    const closers = new WeakMap();
    const onClose = (ctx, fn) => closers.set(ctx, [...closers.get(ctx) ?? [], fn]);
    function stopRow() { return Promise.all((closers.get(this.ctx) ?? []).map(fn => fn())); }

    // One button that starts a demo and stops it again. start(end, own) hands every cleanup to own() as soon as there is
    // something to release, so a failure halfway leaves no camera or connection open. end() is for demos that finish on their own.
    // The row can be closed while start() still waits for a permission: own() then releases at once and returns false.
    function runner(ctx, text, start, stopText = 'Stop') {
        let current = null;
        onClose(ctx, () => current?.());
        return ctx.button(text, async button => {
            if (current) return current();
            const cleanups = [];
            let over = false;
            const own = release => {
                if (over) release?.();
                else if (release) cleanups.push(release);
                return !over;
            };
            const end = current = () => {
                if (over) return;
                over = true;
                current = null;
                button.textContent = text;
                cleanups.reverse().forEach(release => release());
            };
            try { await start(end, own); } catch (err) {
                if (over) return;
                end();
                throw err;
            }
            if (over) return;
            if (!cleanups.length) return end();
            button.textContent = stopText;
        }, 'primary');
    }

    // Counts what a <video> really shows. Returns the function that ends the counting.
    function countFrames(video, onSecond) {
        if (!video.requestVideoFrameCallback) return () => {};
        let frames = 0;
        let since = performance.now();
        let id = video.requestVideoFrameCallback(function tick() {
            frames++;
            const now = performance.now();
            if (now - since > 1000) {
                onSecond(Math.round(frames * 1000 / (now - since)));
                frames = 0;
                since = now;
            }
            id = video.requestVideoFrameCallback(tick);
        });
        return () => video.cancelVideoFrameCallback(id);
    }

    // A moving picture made here, so that the demos work without a camera.
    function testPicture(width = 640, height = 360) {
        const canvas = h('canvas', { width, height });
        const g = canvas.getContext('2d');
        const started = performance.now();
        function draw() {
            const t = (performance.now() - started) / 1000;
            g.fillStyle = '#141414';
            g.fillRect(0, 0, width, height);
            for (let i = 0; i < 12; i++) {
                g.fillStyle = `hsl(${i * 30 + t * 40} 80% 55%)`;
                g.fillRect(i * width / 12, height * (.72 + .14 * Math.sin(t * 2 + i / 2)), width / 12, height);
            }
            g.fillStyle = '#f97316';
            g.font = `600 ${height / 4}px ui-monospace, monospace`;
            g.textAlign = 'center';
            g.fillText(new Date().toLocaleTimeString('en-GB'), width / 2, height * .48);
        }
        let timer = 0;
        const stop = () => clearInterval(timer);
        const start = () => { stop(); draw(); timer = setInterval(draw, 1000 / 30); };
        start();
        return { stream: () => canvas.captureStream(30), start, stop };
    }

    // ---- camera
    const RANGES = {
        zoom: 'Zoom', exposureCompensation: 'Exposure', focusDistance: 'Focus', colorTemperature: 'Colour temperature', iso: 'ISO',
        brightness: 'Brightness', contrast: 'Contrast', saturation: 'Saturation', sharpness: 'Sharpness', pan: 'Pan', tilt: 'Tilt'
    };

    Lab.register({
        id: 'camera',
        group: 'media',
        stop: stopRow,
        title: 'Camera',
        what: 'Live picture, switch between cameras, take a photo, and light, zoom or exposure where the camera offers them. Nothing leaves this page.',
        where: 'All browsers. Light: Android. Zoom and more: depends on browser and camera.',
        docs: `${MDN}MediaDevices/getUserMedia`,
        support: () => captureState('camera', 'The camera'),
        render: ctx => {
            if (!devices?.getUserMedia) return [];
            const video = videoNode();
            const status = note();
            const controls = h('div', { class: 'md-panel' });
            const photo = h('div', { class: 'md-panel' });
            let stream = null;
            let uncount = null;
            let photoUrl = null;
            let turn = 0;

            function close() {
                turn++;
                uncount?.();
                stopTracks(stream);
                stream = null;
                video.srcObject = null;
                video.hidden = true;
                controls.replaceChildren();
                status.textContent = '';
            }

            const shown = value => value === true ? 'on' : value === false || value === undefined ? 'off' : value;
            function tools(track, cameras, end) {
                const can = track.getCapabilities?.() ?? {};
                const now = track.getSettings();
                // An "advanced" constraint the camera can't meet is skipped without an error; only its settings tell.
                const set = async (key, name, value) => {
                    const before = track.getSettings()[key];
                    await track.applyConstraints({ advanced: [{ [key]: value }] });
                    const after = track.getSettings()[key];
                    if (after !== before && after !== false) ctx.prove(`${name}: the camera went from ${shown(before)} to ${shown(after)}`);
                    else if (after !== value) ctx.line(`${name}: the camera stayed at ${shown(after)}`, 'warn');
                };
                const picker = cameras.length > 1 && select(cameras.map((c, i) => [c.deviceId, c.label || `Camera ${i + 1}`]), now.deviceId);
                if (picker) picker.addEventListener('change', () => { picker.disabled = true; open({ deviceId: { exact: picker.value } }, end).catch(err => { end(); ctx.fail(err); }); });
                const torch = can.torch && h('input', { type: 'checkbox' });
                if (torch) {
                    torch.addEventListener('change', () => set('torch', 'Light', torch.checked).catch(ctx.fail));
                }
                const ranges = Object.entries(RANGES).filter(([key]) => can[key]?.max > can[key]?.min).map(([key, name]) => {
                    const slider = h('input', { type: 'range', min: String(can[key].min), max: String(can[key].max), step: String(can[key].step || 'any'), 'aria-label': name });
                    slider.value = now[key] ?? can[key].min;
                    slider.addEventListener('change', () => set(key, name, Number(slider.value)).catch(ctx.fail));
                    return label(name, slider);
                });
                controls.replaceChildren(...[
                    picker && label('Camera', picker),
                    ctx.button('Take a photo', () => takePhoto(track)),
                    torch && check(torch, 'Light'),
                    ...ranges
                ].filter(Boolean));
            }

            async function open(choice, end) {
                // Android hands out one camera at a time: the old one has to be free before the next is asked for.
                close();
                const mine = turn;
                const got = await capture({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, zoom: true, ...choice } });
                if (mine !== turn) return stopTracks(got);
                stream = got;
                const [track] = stream.getVideoTracks();
                track.addEventListener('ended', () => {
                    if (mine !== turn) return;
                    ctx.line('The camera is gone or was taken away', 'warn');
                    end();
                });
                video.srcObject = stream;
                video.hidden = false;
                await video.play();
                let proven = false;
                uncount = countFrames(video, fps => {
                    status.textContent = `${video.videoWidth} × ${video.videoHeight}, ${fps} frames per second`;
                    if (!proven) ctx.prove(`Live picture, ${video.videoWidth} × ${video.videoHeight} at ${fps} frames per second`);
                    proven = true;
                });
                const cameras = (await devices.enumerateDevices()).filter(d => d.kind === 'videoinput');
                if (mine === turn) tools(track, cameras, end);
            }

            async function takePhoto(track) {
                let blob = null;
                let how = 'frame of the video';
                if ('ImageCapture' in window) {
                    // A still can be larger than the video. Some cameras refuse it, then a video frame has to do.
                    blob = await new ImageCapture(track).takePhoto().catch(() => null);
                    if (blob) how = 'photo by the camera';
                }
                if (!blob) {
                    const canvas = h('canvas', { width: video.videoWidth, height: video.videoHeight });
                    canvas.getContext('2d').drawImage(video, 0, 0);
                    blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', .9));
                }
                if (photoUrl) URL.revokeObjectURL(photoUrl);
                photoUrl = URL.createObjectURL(blob);
                const image = h('img', { class: 'md-video', alt: 'The photo you just took', src: photoUrl });
                await image.decode();
                photo.replaceChildren(image, note(`${image.naturalWidth} × ${image.naturalHeight}, ${kilobytes(blob.size)}, ${how}`),
                    ctx.button('Save', () => Lab.download(`photo.${blob.type.split('/')[1] || 'jpg'}`, blob, blob.type)),
                    ctx.button('Discard', () => photo.replaceChildren()));
                ctx.prove(`Photo of ${image.naturalWidth} × ${image.naturalHeight} taken (${how}, ${blob.type})`);
            }

            return [runner(ctx, 'Start the camera', (end, own) => {
                own(close);
                return open({ facingMode: 'environment' }, end);
            }), video, status, controls, photo];
        }
    });

    // ---- capability elements
    const ASKERS = [
        ['camera', 'HTMLCameraElement', 'track', 'Camera'],
        ['microphone', 'HTMLMicrophoneElement', 'track', 'Microphone'],
        ['usermedia', 'HTMLUserMediaElement', 'stream', 'Both']
    ];
    const askers = ASKERS.filter(([, type]) => type in window);

    Lab.register({
        id: 'capability-elements',
        group: 'media',
        stop: stopRow,
        title: 'Camera button drawn by the browser',
        what: 'The new <camera>, <microphone> and <usermedia> elements: the browser draws the button and knows the click was yours, so it can also undo an earlier “no” right here.',
        where: 'Chrome and Edge from 151 (<usermedia>) and 153 (the other two).',
        docs: 'https://developer.chrome.com/blog/usermedia-html-element',
        support: () => askers.length ? 'ready' : 'no',
        render: ctx => {
            if (!askers.length) return [];
            const video = videoNode();
            const status = note();
            let live = [];
            const stopAll = () => {
                live.forEach(track => track.stop());
                live = [];
                video.srcObject = null;
                video.hidden = stop.hidden = true;
                status.textContent = '';
            };
            const stop = ctx.button('Stop', stopAll);
            stop.hidden = true;
            onClose(ctx, stopAll);
            const elements = askers.map(([tag, , property, name]) => {
                const el = h(tag, { class: 'md-ask' }, h('span', {}, name));
                el.setConstraints?.(tag === 'usermedia' ? { video: {}, audio: {} } : {});
                el.addEventListener(property, () => {
                    const got = property === 'track' ? [el.track] : el.stream?.getTracks() ?? [];
                    live = [...new Set([...live, ...got.filter(Boolean)])];
                    got.forEach(t => t?.addEventListener('ended', () => {
                        if (!live.includes(t)) return;
                        ctx.line(`The ${t.kind} device is gone or was taken away`, 'warn');
                        stopAll();
                    }));
                    const picture = live.find(t => t.kind === 'video');
                    video.srcObject = picture ? new MediaStream([picture]) : null;
                    video.hidden = !picture;
                    stop.hidden = false;
                    status.textContent = `Running: ${live.map(t => t.kind).join(' and ')}`;
                    ctx.prove(`<${tag}> delivered ${plural(got.length, 'live track')} (${got.map(t => t.kind).join(', ')}) without a call to getUserMedia()`);
                });
                el.addEventListener('error', () => ctx.line(el.error?.name === 'InvalidStateError'
                    ? `The browser refused this click: ${el.error.message} Wait a moment and click again.` : `<${tag}>: ${el.error?.name ?? 'failed'}`, 'error'));
                el.addEventListener('cancel', () => ctx.line('You closed the question', 'warn'));
                return el;
            });
            return [...elements, stop, video, status];
        }
    });

    // ---- microphone
    Lab.register({
        id: 'microphone',
        group: 'media',
        stop: stopRow,
        title: 'Microphone level',
        what: 'Shows the sound wave and the level live. The sound is measured and thrown away.',
        where: 'All browsers.',
        docs: `${MDN}AnalyserNode`,
        support: () => captureState('microphone', 'The microphone'),
        render: ctx => {
            if (!devices?.getUserMedia) return [];
            const canvas = h('canvas', { class: 'md-wave', width: 700, height: 90, 'aria-label': 'Sound wave' });
            const level = h('progress', { max: 60, value: 0, class: 'wide', 'aria-label': 'Level' });
            const status = note();
            const boxes = Object.fromEntries([['echoCancellation', 'Echo cancellation'], ['noiseSuppression', 'Noise suppression'], ['autoGainControl', 'Automatic level']]
                .map(([key, text]) => [key, check(h('input', { type: 'checkbox', checked: true, dataset: { key } }), text)]));
            const wanted = () => Object.fromEntries(Object.entries(boxes).map(([key, el]) => [key, el.firstChild.checked]));

            return [runner(ctx, 'Start the microphone', async (end, own) => {
                const stream = await capture({ audio: wanted() });
                if (!own(() => stopTracks(stream))) return;
                const audio = new AudioContext();
                own(() => audio.close());
                await audio.resume();
                const analyser = new AnalyserNode(audio, { fftSize: 2048 });
                audio.createMediaStreamSource(stream).connect(analyser);
                const samples = new Float32Array(analyser.fftSize);
                const g = canvas.getContext('2d');
                const started = performance.now();
                let loudest = 0;
                let proven = false;
                let warned = false;
                let frame = 0;
                stream.getAudioTracks()[0].addEventListener('ended', () => {
                    ctx.line('The microphone is gone or was taken away', 'warn');
                    end();
                });
                (function draw() {
                    frame = requestAnimationFrame(draw);
                    analyser.getFloatTimeDomainData(samples);
                    const peak = samples.reduce((max, v) => Math.max(max, Math.abs(v)), 0);
                    const db = 20 * Math.log10(peak);
                    loudest = Math.max(loudest, peak);
                    level.value = Math.max(0, 60 + db);
                    g.clearRect(0, 0, canvas.width, canvas.height);
                    g.strokeStyle = '#f97316';
                    g.lineWidth = 2;
                    g.beginPath();
                    for (let x = 0; x < canvas.width; x++) g.lineTo(x, 45 - samples[Math.floor(x / canvas.width * samples.length)] * 45);
                    g.stroke();
                    status.textContent = `${db > -90 ? `${Math.round(db) || 0} dB (0 dB is the maximum)` : 'Silence'}, ${audio.sampleRate} Hz`;
                    if (proven || performance.now() - started < 1500) return;
                    if (!loudest) {
                        if (!warned) ctx.line('Only digital silence arrives. Is the microphone muted in the system?', 'warn');
                        warned = true;
                        return;
                    }
                    proven = true;
                    ctx.prove(`Sound measured at ${audio.sampleRate} Hz, loudest peak ${Math.round(20 * Math.log10(loudest)) || 0} dB (0 dB is the maximum)`);
                })();
                own(() => {
                    cancelAnimationFrame(frame);
                    level.value = 0;
                    g.clearRect(0, 0, canvas.width, canvas.height);
                    status.textContent = '';
                });
            }), h('div', { class: 'md-panel' }, ...Object.values(boxes)), canvas, level, status];
        }
    });

    // ---- recording
    const VIDEO_TYPES = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4;codecs=avc1.42E01E,opus', 'video/mp4;codecs=av01.0.04M.08,opus',
        'video/webm;codecs=av01.0.04M.08,opus', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus'];
    const AUDIO_TYPES = ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4;codecs=opus', 'audio/webm;codecs=opus', 'audio/ogg;codecs=opus'];

    Lab.register({
        id: 'media-recorder',
        group: 'media',
        stop: stopRow,
        title: 'Record sound and video',
        what: 'Records the camera, the microphone or a test picture to a file you can play and save.',
        where: 'All browsers; the file formats differ.',
        docs: `${MDN}MediaStream_Recording_API`,
        support: () => 'MediaRecorder' in window ? 'ready' : 'no',
        render: ctx => {
            if (!('MediaRecorder' in window)) return [];
            const source = select([['test', 'Test picture and tone'], ['camera', 'Camera and microphone'], ['microphone', 'Microphone']], 'test');
            const format = select([], '');
            const preview = videoNode();
            const status = note();
            const result = h('div', { class: 'md-panel' });
            let url = null;
            const formats = () => {
                const usable = (source.value === 'microphone' ? AUDIO_TYPES : VIDEO_TYPES).filter(t => MediaRecorder.isTypeSupported(t));
                format.replaceChildren(...(usable.length ? usable : ['']).map(t => h('option', { value: t }, t.replace(';codecs=', ': ') || 'Browser’s choice')));
            };
            source.addEventListener('change', formats);
            formats();

            async function input(own) {
                if (source.value === 'camera') return capture({ video: true, audio: true });
                if (source.value === 'microphone') return capture({ audio: true });
                const picture = testPicture();
                own(picture.stop);
                const audio = new AudioContext();
                own(() => audio.close());
                await audio.resume();
                const tone = new OscillatorNode(audio, { frequency: 440 });
                const out = audio.createMediaStreamDestination();
                tone.connect(new GainNode(audio, { gain: .1 })).connect(out);
                tone.start();
                return new MediaStream([...picture.stream().getTracks(), ...out.stream.getTracks()]);
            }

            async function show(blob, seconds, type) {
                if (url) URL.revokeObjectURL(url);
                url = URL.createObjectURL(blob);
                const isVideo = type.startsWith('video');
                const player = h(isVideo ? 'video' : 'audio', { controls: true, playsinline: true, src: url, class: isVideo ? 'md-video' : null });
                const extension = type.includes('mp4') ? isVideo ? 'mp4' : 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
                result.replaceChildren(player, note(`${seconds.toFixed(1)} s, ${kilobytes(blob.size)}, ${type}`),
                    ctx.button('Save', () => Lab.download(`recording.${extension}`, blob, type)),
                    ctx.button('Discard', () => { result.replaceChildren(); URL.revokeObjectURL(url); url = null; }));
                await new Promise((resolve, reject) => {
                    player.addEventListener('loadedmetadata', resolve, { once: true });
                    player.addEventListener('error', () => reject(new Error('The browser can’t play its own recording')), { once: true });
                });
                ctx.prove(`${seconds.toFixed(1)} s recorded as ${type}, ${kilobytes(blob.size)}, readable again${isVideo ? ` at ${player.videoWidth} × ${player.videoHeight}` : ''}`);
            }

            const hold = ctx.button('Pause', () => {});
            hold.hidden = true;
            return [runner(ctx, 'Record', async (end, own) => {
                const stream = await input(own);
                if (!own(() => stopTracks(stream))) return;
                const recorder = new MediaRecorder(stream, format.value ? { mimeType: format.value } : {});
                const parts = [];
                let running = 0;
                let since = performance.now();
                const seconds = () => (running + (recorder.state === 'recording' ? performance.now() - since : 0)) / 1000;
                recorder.ondataavailable = ({ data }) => data.size && parts.push(data);
                recorder.onerror = ({ error }) => { ctx.fail(error); end(); };
                stream.getTracks().forEach(t => t.addEventListener('ended', () => { if (recorder.state !== 'inactive') end(); }));
                let length = 0;
                recorder.onstop = () => {
                    const type = recorder.mimeType || parts[0]?.type || format.value;
                    if (parts.length) show(new Blob(parts, { type }), length, type).catch(ctx.fail);
                    else ctx.line('Nothing was recorded', 'warn');
                };
                recorder.start(500);
                const timer = setInterval(() => { status.textContent = `${recorder.state === 'paused' ? 'Paused' : 'Recording'}, ${seconds().toFixed(1)} s`; }, 200);
                hold.hidden = false;
                hold.textContent = 'Pause';
                hold.onclick = () => {
                    if (recorder.state === 'recording') { running += performance.now() - since; recorder.pause(); hold.textContent = 'Resume'; }
                    else if (recorder.state === 'paused') { since = performance.now(); recorder.resume(); hold.textContent = 'Pause'; }
                };
                if (stream.getVideoTracks().length) {
                    preview.srcObject = new MediaStream(stream.getVideoTracks());
                    preview.hidden = false;
                }
                own(() => {
                    length = seconds();
                    clearInterval(timer);
                    if (recorder.state !== 'inactive') recorder.stop();
                    hold.hidden = preview.hidden = true;
                    preview.srcObject = null;
                    status.textContent = '';
                });
            }), hold, h('div', { class: 'md-panel' }, label('Source', source), label('Format', format)), preview, status, result];
        }
    });

    // ---- screen capture
    Lab.register({
        id: 'screen-capture',
        group: 'media',
        stop: stopRow,
        title: 'Screen capture',
        what: 'You pick a screen, window or tab, and its picture shows up here. In Chrome the capture can be cut down to one element of this page, and a captured tab can be zoomed from here.',
        where: 'Desktop browsers, Safari on iOS from 27. Not on Android.',
        docs: `${MDN}Screen_Capture_API`,
        support: () => devices && 'getDisplayMedia' in devices ? 'ready' : 'no',
        render: (ctx, demo) => {
            if (!devices || !('getDisplayMedia' in devices)) return [];
            const video = videoNode();
            const status = note();
            const tools = h('div', { class: 'md-panel' });
            const sound = h('input', { type: 'checkbox' });

            async function share(options, end, own, onLive) {
                const controller = 'CaptureController' in window ? new CaptureController() : null;
                const asked = devices.getDisplayMedia({ video: true, audio: sound.checked, surfaceSwitching: 'include', ...options, ...(controller && { controller }) });
                let stream;
                try { stream = await asked; } catch (err) {
                    if (err.name !== 'NotAllowedError') throw err;
                    return ctx.line('Nothing shared', 'warn');
                }
                if (!own(() => stopTracks(stream))) return;
                // Keeps this page in front instead of jumping to the captured tab. Only allowed right after the choice.
                try { controller?.setFocusBehavior?.('focus-capturing-application'); } catch { /* a screen was chosen, no focus to steer */ }
                const [track] = stream.getVideoTracks();
                track.addEventListener('ended', () => { ctx.line('Sharing was ended outside this page'); end(); });
                own(() => {
                    video.srcObject = null;
                    video.hidden = true;
                    tools.replaceChildren();
                    status.textContent = '';
                });
                video.srcObject = stream;
                video.hidden = false;
                await video.play();
                const surface = { monitor: 'Whole screen', window: 'Window', browser: 'Tab' }[track.getSettings().displaySurface] ?? 'Picture';
                let proven = false;
                own(countFrames(video, fps => {
                    status.textContent = `${surface}, ${video.videoWidth} × ${video.videoHeight}, ${fps} frames per second${stream.getAudioTracks().length ? ', with sound' : ''}`;
                }));
                // A still screen may send a single frame, so the proof does not wait for a rate.
                const prove = text => { proven = true; ctx.prove(text ?? `${surface} captured at ${video.videoWidth} × ${video.videoHeight}`); };
                await pause(300);
                if (!own()) return;
                status.textContent = `${surface}, ${video.videoWidth} × ${video.videoHeight}`;
                if (onLive) await onLive(track, prove);
                else zoomTools(track, controller);
                if (!proven && own()) prove();
            }

            function zoomTools(track, controller) {
                if (track.getSettings().displaySurface !== 'browser' || !controller?.increaseZoomLevel) return;
                const zoom = method => async () => {
                    const before = controller.zoomLevel;
                    await controller[method]();
                    if (controller.zoomLevel !== before) ctx.prove(`Zoomed the captured tab from ${before} % to ${controller.zoomLevel} %`);
                };
                tools.replaceChildren(note('The captured tab can be zoomed from here:'), ctx.button('Zoom out', zoom('decreaseZoomLevel')), ctx.button('Zoom in', zoom('increaseZoomLevel')));
            }

            return [
                runner(ctx, 'Share something', (end, own) => share({ selfBrowserSurface: 'include' }, end, own)),
                'CropTarget' in window && runner(ctx, 'Only this row', (end, own) => share({ preferCurrentTab: true, selfBrowserSurface: 'include' }, end, own, async (track, prove) => {
                    const before = `${video.videoWidth} × ${video.videoHeight}`;
                    const target = await CropTarget.fromElement(demo);
                    try { await track.cropTo(target); } catch { return ctx.line('Cropping works only when you share this very tab', 'warn'); }
                    await pause(600);
                    if (video.srcObject) prove(`Capture of this tab cropped to one element: ${before} became ${video.videoWidth} × ${video.videoHeight}`);
                })),
                check(sound, 'With sound'), video, status, tools
            ].filter(Boolean);
        }
    });

    // ---- audio output
    const canSink = () => 'setSinkId' in (window.AudioContext?.prototype ?? {}) || 'setSinkId' in HTMLMediaElement.prototype;

    Lab.register({
        id: 'audio-output',
        group: 'media',
        title: 'Choose the loudspeaker',
        what: 'Plays a tone on the output you choose, for example on the headset while music keeps running on the speakers.',
        where: 'Chrome, Edge, Firefox and Safari on desktop. Android offers no choice.',
        docs: `${MDN}Audio_Output_Devices_API`,
        support: () => !canSink() || !(devices?.selectAudioOutput || devices?.enumerateDevices) ? 'no'
            : ANDROID ? ['no', 'Android decides itself where sound goes, a page can’t choose.'] : 'ready',
        render: ctx => {
            if (!canSink() || !devices || ANDROID) return [];
            const host = h('div', { class: 'md-panel' });
            let outputs = [];

            async function play(id) {
                const audio = new AudioContext();
                const tone = new OscillatorNode(audio, { frequency: 523 });
                const volume = new GainNode(audio, { gain: .15 });
                tone.connect(volume);
                let element = null;
                try {
                    if (audio.setSinkId) {
                        await audio.setSinkId(id);
                        volume.connect(audio.destination);
                    } else {
                        const out = audio.createMediaStreamDestination();
                        volume.connect(out);
                        element = h('audio', {});
                        element.srcObject = out.stream;
                        await element.setSinkId(id);
                        await element.play();
                    }
                    await audio.resume();
                    tone.start();
                    await pause(900);
                    const where = audio.setSinkId ? audio.sinkId : element.sinkId;
                    if (where !== id) throw new Error('The browser used another output');
                    // With nothing but the default there was no choice, and the tone would have come from there anyway.
                    if (outputs.length < 2 && ['', 'default'].includes(id)) return ctx.line('The tone went to the only output the browser names, so nothing was chosen', 'warn');
                    ctx.confirm('Did the tone come from that output?', `Tone routed to output ${outputs.findIndex(o => o.deviceId === id) + 1} of ${outputs.length}`);
                } finally {
                    element?.pause();
                    audio.close();
                }
            }

            function draw() {
                const nameless = outputs.some(o => !o.label);
                const choice = select(outputs.map((o, i) => [o.deviceId, o.label || `Output ${i + 1}`]), outputs[0]?.deviceId, 'Output');
                host.replaceChildren(...(outputs.length ? [choice, ctx.button('Play a tone there', () => play(choice.value))] : [note('The browser names no output.')]),
                    ...(nameless ? [note('Names and further outputs appear once a page may use the microphone.'), ctx.button('Allow the microphone for that', async () => {
                        stopTracks(await capture({ audio: true }));
                        await update();
                    })] : []));
            }
            async function update() {
                outputs = (await devices.enumerateDevices()).filter(d => d.kind === 'audiooutput');
                draw();
                ctx.line(`${plural(outputs.length, 'output')} listed`);
            }
            devices.addEventListener?.('devicechange', () => { if (outputs.length) update(); });
            return [
                devices.selectAudioOutput ? ctx.button('Choose an output', async () => {
                    const chosen = await devices.selectAudioOutput();
                    outputs = [...outputs.filter(o => o.deviceId !== chosen.deviceId), chosen].reverse();
                    draw();
                }, 'primary') : ctx.button('List the outputs', update, 'primary'),
                host
            ];
        }
    });

    // ---- audio session
    Lab.register({
        id: 'audio-session',
        group: 'media',
        stop: stopRow,
        title: 'Audio session',
        what: 'Tells the system what kind of sound the page makes. As “playback” it is heard on an iPhone even with the ring switch on silent, as “ambient” it is not and mixes with other apps.',
        where: 'Safari on iOS, iPadOS and macOS.',
        docs: `${MDN}Audio_Session_API`,
        support: () => 'audioSession' in navigator ? 'ready' : 'no',
        render: ctx => {
            if (!('audioSession' in navigator)) return [];
            const type = select([['playback'], ['ambient'], ['transient'], ['transient-solo'], ['play-and-record'], ['auto']], 'playback', 'Kind of sound');
            return [type, runner(ctx, 'Play a tone as this type', async (end, own) => {
                const wanted = type.value;
                navigator.audioSession.type = wanted;
                own(() => { navigator.audioSession.type = 'auto'; });
                const audio = new AudioContext();
                own(() => audio.close());
                await audio.resume();
                const tone = new OscillatorNode(audio, { frequency: 440 });
                tone.connect(new GainNode(audio, { gain: .15 })).connect(audio.destination);
                tone.start();
                if (navigator.audioSession.type !== wanted) ctx.line('The browser did not take this type', 'warn');
                else ctx.confirm('Set the phone to silent and back. Did the tone behave as described?', `Audio session type “${wanted}” with a tone`);
            })];
        },
        reset: () => { if ('audioSession' in navigator) navigator.audioSession.type = 'auto'; }
    });

    // ---- picture-in-picture
    Lab.register({
        id: 'video-pip',
        group: 'media',
        stop: stopRow,
        title: 'Video in a floating window',
        what: 'Lifts a running clock into a small window that stays above all other apps.',
        where: 'Chrome, Edge, Safari; Firefox from 153. On Android and iOS as the system’s own floating window.',
        docs: `${MDN}Picture-in-Picture_API`,
        support: () => !('requestPictureInPicture' in HTMLVideoElement.prototype) ? 'no'
            : document.pictureInPictureEnabled === false ? ['blocked', 'The browser or the system has floating video switched off.'] : 'ready',
        render: ctx => {
            if (!('requestPictureInPicture' in HTMLVideoElement.prototype)) return [];
            // Safari and Firefox may only float a video in the very click, so it has to be loaded before. It stands still until then.
            const picture = testPicture(480, 270);
            const video = videoNode();
            const status = note();
            video.hidden = false;
            video.addEventListener('loadeddata', picture.stop, { once: true });
            video.srcObject = picture.stream();
            return [runner(ctx, 'Float the clock', async (end, own) => {
                const request = video.requestPictureInPicture();
                picture.start();
                own(() => {
                    video.onleavepictureinpicture = null;
                    picture.stop();
                    status.textContent = '';
                });
                const floating = await request;
                if (!own(() => document.exitPictureInPicture().catch(() => {}))) return;
                await video.play();
                const size = () => `${floating.width} × ${floating.height}`;
                status.textContent = `Floating at ${size()}. Resize it, or switch to another app.`;
                ctx.prove(`Video floats in its own window of ${size()}`);
                floating.addEventListener('resize', () => { status.textContent = `Resized to ${size()}`; });
                video.onleavepictureinpicture = () => { ctx.line('The floating window was closed'); end(); };
            }, 'Bring it back'), video, status];
        }
    });

    // ---- remote playback
    Lab.register({
        id: 'remote-playback',
        group: 'media',
        stop: stopRow,
        title: 'Play on a TV',
        what: 'Looks for a Chromecast or AirPlay device and moves a video there.',
        where: 'Chrome and Edge (Cast), Safari (AirPlay), with such a device in the same network.',
        docs: `${MDN}Remote_Playback_API`,
        support: () => 'remote' in HTMLMediaElement.prototype ? 'ready' : 'no',
        render: ctx => {
            if (!('remote' in HTMLMediaElement.prototype)) return [];
            const video = videoNode();
            const status = note();
            const address = h('input', { type: 'url', placeholder: 'https://… address of a video, or leave empty', 'aria-label': 'Address of a video' });
            const tools = h('div', { class: 'md-panel' });

            // Chrome ignores videos of 15 s and less. A recording made here has no end in its header, which counts as long enough.
            async function recorded() {
                const picture = testPicture();
                const recorder = new MediaRecorder(picture.stream());
                const parts = [];
                recorder.ondataavailable = ({ data }) => parts.push(data);
                recorder.start();
                await pause(4000);
                await new Promise(resolve => { recorder.onstop = resolve; recorder.stop(); });
                picture.stop();
                return URL.createObjectURL(new Blob(parts, { type: recorder.mimeType }));
            }

            return [address, runner(ctx, 'Look for a TV', async (end, own) => {
                status.textContent = address.value ? 'Loading the video' : 'Making a short clip';
                const { remote } = video;
                const states = new AbortController();
                own(() => {
                    states.abort();
                    remote.cancelWatchAvailability().catch(() => {});
                    video.pause();
                    video.removeAttribute('src');
                    video.load();
                    video.hidden = true;
                    tools.replaceChildren();
                    status.textContent = '';
                });
                let url = address.value;
                if (!url) {
                    url = await recorded();
                    if (!own(() => URL.revokeObjectURL(url))) return;
                }
                video.src = url;
                video.loop = true;
                video.hidden = false;
                await video.play().catch(() => { throw new Error('This video can’t be played'); });
                const cast = ctx.button('Choose a device', () => remote.prompt().catch(err => {
                    if (err.name === 'NotFoundError') throw new Error('No device found in this network');
                    if (err.name === 'NotAllowedError') return ctx.line('Nothing chosen', 'warn');
                    throw err;
                }));
                remote.addEventListener('connecting', () => { status.textContent = 'Connecting'; }, states);
                remote.addEventListener('connect', () => {
                    status.textContent = 'The video plays on the other device';
                    ctx.prove('Remote playback connected, the video runs on another device');
                }, states);
                remote.addEventListener('disconnect', () => { status.textContent = 'Back on this device'; }, states);
                tools.replaceChildren(cast);
                try {
                    await remote.watchAvailability(found => {
                        status.textContent = found ? 'A device is within reach' : 'No device within reach so far';
                    });
                } catch (err) {
                    if (err.name !== 'NotSupportedError') throw err;
                    status.textContent = 'This browser can’t watch for devices, but it may still find one when you choose.';
                }
            }), video, status, tools, note('A TV fetches the video itself, so a clip made in this page only plays there if the browser streams it. The address of a video on the web is the safer choice.')];
        }
    });

    // ---- presentation: the same page serves both screens
    const receiver = navigator.presentation?.receiver;

    function secondScreen() {
        const clock = h('b');
        const text = h('p', {}, 'PWA Lab, second screen');
        const tick = () => { clock.textContent = new Date().toLocaleTimeString('en-GB'); };
        tick();
        setInterval(tick, 500);
        document.body.append(h('div', { class: 'md-second' }, clock, text));
        const serve = connection => connection.addEventListener('message', ({ data }) => {
            const message = JSON.parse(data);
            if (message.text) text.textContent = message.text;
            connection.send(JSON.stringify({ id: message.id, width: innerWidth, height: innerHeight }));
        });
        receiver.connectionList.then(found => {
            found.connections.forEach(serve);
            found.addEventListener('connectionavailable', ({ connection }) => serve(connection));
        });
    }

    Lab.register({
        id: 'presentation',
        group: 'media',
        stop: stopRow,
        title: 'Second screen',
        what: 'Opens a page of its own on a TV or projector and talks to it, like presenter view and slides.',
        where: 'Chrome and Edge with a Cast device; on some systems also a second monitor.',
        docs: `${MDN}Presentation_API`,
        support: () => !('PresentationRequest' in window) ? 'no' : WEB ? 'ready' : ['no', 'Another screen can only load this page from a web address.'],
        init: () => { if (receiver) secondScreen(); },
        render: ctx => {
            if (!('PresentationRequest' in window) || !WEB) return [];
            const status = note();
            const text = h('input', { type: 'text', placeholder: 'Text for the other screen', 'aria-label': 'Text for the other screen', value: 'Hello from the first screen' });
            const tools = h('div', { class: 'md-panel' });
            const request = new PresentationRequest([new URL('./?second-screen=1', location.href).href]);
            request.getAvailability().then(availability => {
                const show = () => { status.textContent = availability.value ? 'A second screen is within reach.' : 'No second screen within reach so far.'; };
                show();
                availability.addEventListener('change', show);
            }, () => { status.textContent = 'This browser can’t watch for screens, but it may still find one when you start.'; });

            return [runner(ctx, 'Present', async (end, own) => {
                let connection;
                try { connection = await request.start(); } catch (err) {
                    if (err.name === 'NotFoundError') throw new Error('No screen found');
                    if (err.name !== 'NotAllowedError') throw err;
                    return ctx.line('Nothing chosen', 'warn');
                }
                if (!own(() => {
                    if (connection.state !== 'terminated') connection.terminate();
                    tools.replaceChildren();
                })) return;
                const sent = new Map();
                const send = () => {
                    const id = crypto.randomUUID();
                    sent.set(id, performance.now());
                    connection.send(JSON.stringify({ id, text: text.value }));
                };
                connection.addEventListener('message', ({ data }) => {
                    const { id, width, height } = JSON.parse(data);
                    if (sent.has(id)) ctx.prove(`Second screen of ${Number(width)} × ${Number(height)} answered after ${Math.round(performance.now() - sent.get(id))} ms`);
                });
                connection.addEventListener('connect', send);
                connection.addEventListener('close', () => { ctx.line('The connection was closed', 'warn'); end(); });
                connection.addEventListener('terminate', () => { ctx.line('The second screen was closed', 'warn'); end(); });
                if (connection.state === 'connected') send();
                tools.replaceChildren(text, ctx.button('Send', send));
            }, 'End the presentation'), status, tools];
        }
    });

    // ---- speech output
    Lab.register({
        id: 'speech-synthesis',
        group: 'media',
        stop: stopRow,
        title: 'Read aloud',
        what: 'Speaks a text with one of the system’s voices and marks the word being spoken.',
        where: 'All browsers, if the system has voices. Chrome on Linux needs speech-dispatcher and the start option --enable-speech-dispatcher.',
        docs: `${MDN}SpeechSynthesis`,
        support: () => !('speechSynthesis' in window) ? 'no'
            : speechSynthesis.getVoices().length ? 'ready' : ['no', 'The function exists, but the browser lists no voice, so nothing would be heard.'],
        // Voices load in the background; the first call usually returns none.
        init: ctx => { if ('speechSynthesis' in window) speechSynthesis.addEventListener?.('voiceschanged', ctx.refresh); },
        render: ctx => {
            if (!('speechSynthesis' in window)) return [];
            const text = h('textarea', { rows: 2, 'aria-label': 'Text to speak' });
            text.value = 'The browser speaks this sentence, one word after the other.';
            const voice = select([], '');
            const rate = h('input', { type: 'range', min: '0.5', max: '2', step: '0.1', value: '1' });
            const spoken = h('p', { class: 'md-text' });
            const privacy = note();
            const chosen = () => speechSynthesis.getVoices().find(v => v.voiceURI === voice.value);
            const tellPrivacy = () => { privacy.textContent = !chosen() ? '' : chosen().localService ? 'This voice runs on the device.' : 'This voice is an online service: the text is sent there.'; };
            function voices() {
                const own = navigator.language.slice(0, 2);
                const all = speechSynthesis.getVoices().sort((a, b) => b.lang.startsWith(own) - a.lang.startsWith(own) || a.lang.localeCompare(b.lang));
                const before = voice.value;
                voice.replaceChildren(...all.map(v => h('option', { value: v.voiceURI, selected: v.voiceURI === before }, `${v.name} (${v.lang})`)));
                tellPrivacy();
            }
            voices();
            speechSynthesis.addEventListener?.('voiceschanged', voices);
            voice.addEventListener('change', tellPrivacy);
            return [text, h('div', { class: 'md-panel' }, label('Voice', voice), label('Speed', rate)), runner(ctx, 'Speak', (end, own) => {
                const content = text.value;
                const said = new SpeechSynthesisUtterance(content);
                const selected = chosen();
                if (selected) { said.voice = selected; said.lang = selected.lang; }
                said.rate = Number(rate.value);
                let words = 0;
                let started = 0;
                said.onstart = () => { started = performance.now(); };
                said.onboundary = ({ name, charIndex, charLength }) => {
                    if (name !== 'word') return;
                    words++;
                    const until = charIndex + (charLength || content.slice(charIndex).search(/\s|$/));
                    spoken.replaceChildren(content.slice(0, charIndex), h('mark', {}, content.slice(charIndex, until)), content.slice(until));
                };
                said.onend = () => {
                    const seconds = (performance.now() - started) / 1000;
                    end();
                    ctx.confirm('Did you hear it?', `${content.length} characters spoken in ${seconds.toFixed(1)} s with ${plural(words, 'word mark')}, ${selected?.localService ? 'voice on the device' : 'online voice'}`);
                };
                said.onerror = ({ error }) => {
                    end();
                    if (!['canceled', 'interrupted'].includes(error)) ctx.fail(new Error(`The voice failed: ${error}`));
                };
                speechSynthesis.cancel();
                speechSynthesis.speak(said);
                own(() => {
                    spoken.textContent = '';
                    if (speechSynthesis.speaking || speechSynthesis.pending) speechSynthesis.cancel();
                });
            }), spoken, privacy];
        }
    });

    // ---- speech recognition
    const Recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition;
    const FIREFOX = /Firefox\//.test(navigator.userAgent);
    const HEARD_ERRORS = {
        'not-allowed': 'Microphone or speech recognition was refused', 'no-speech': 'Nothing was said', 'audio-capture': 'No microphone',
        network: 'The recognition service could not be reached', 'language-not-supported': 'This language is not available',
        'service-not-allowed': 'The browser offers no recognition here, or the language pack is not installed'
    };

    Lab.register({
        id: 'speech-recognition',
        group: 'media',
        stop: stopRow,
        title: 'Speech to text',
        what: 'Writes down what you say.',
        where: 'Chrome, Edge and Safari; Firefox on desktop from 160.',
        docs: `${MDN}SpeechRecognition`,
        support: async () => !Recognition ? 'no' : await denied('microphone') ? blocked('The microphone') : 'ready',
        render: ctx => {
            if (!Recognition) return [];
            const language = h('input', { type: 'text', value: navigator.language, style: 'width:110px', 'aria-label': 'Language' });
            const canLocal = 'available' in Recognition && 'processLocally' in Recognition.prototype;
            const local = h('input', { type: 'checkbox', checked: canLocal });
            const text = h('p', { class: 'md-text' });
            const privacy = note(FIREFOX ? 'Firefox recognises speech on this device.'
                : canLocal ? 'Without this tick the browser sends the sound to its maker’s servers (Chrome: Google). With it, nothing leaves the device; the language pack is downloaded once.'
                    : 'The browser may send the sound to its maker’s servers (Chrome: Google, Safari: Apple). It does not let a page prevent that.');

            // Asked for only on a click: Chromium's headless shell crashes on available().
            async function languagePack() {
                const options = { langs: [language.value], processLocally: true };
                const state = await Recognition.available(options);
                if (state === 'available') return;
                if (state === 'unavailable') throw new Error('No language pack for this language. Remove the tick to use the online service.');
                ctx.line('Downloading the language pack, this happens once');
                if (!await Recognition.install(options)) throw new Error('The language pack could not be installed');
                ctx.line('Language pack installed', 'success');
            }

            return [runner(ctx, 'Listen', async (end, own) => {
                if (canLocal && local.checked) await languagePack();
                if (!own()) return;
                const heard = new Recognition();
                heard.lang = language.value;
                heard.interimResults = true;
                heard.continuous = true;
                if (canLocal) heard.processLocally = local.checked;
                let done = '';
                let results = 0;
                let confidence = 0;
                heard.onresult = event => {
                    const interim = [];
                    for (let i = event.resultIndex; i < event.results.length; i++) {
                        const best = event.results[i][0];
                        if (!event.results[i].isFinal) { interim.push(best.transcript); continue; }
                        done += `${best.transcript.trim()} `;
                        results++;
                        confidence = best.confidence;
                    }
                    text.replaceChildren(done, h('i', {}, interim.join('')));
                };
                heard.onerror = ({ error }) => { if (error !== 'aborted') ctx.line(HEARD_ERRORS[error] ?? error, 'error'); };
                heard.onend = () => {
                    text.textContent = done;
                    const words = done.split(/\s+/).filter(Boolean).length;
                    if (words) ctx.prove(`${plural(words, 'word')} recognised in ${plural(results, 'result')}${confidence ? `, confidence ${confidence.toFixed(2)}` : ''}, ${FIREFOX || (canLocal && local.checked) ? 'on the device' : 'by the browser’s service'}`);
                    end();
                };
                heard.start();
                text.replaceChildren(h('i', {}, 'Say something'));
                own(() => heard.stop());
            }), label('Language', language), canLocal && !FIREFOX && check(local, 'Only on this device'), text, privacy].filter(Boolean);
        }
    });

    // ---- WebCodecs
    const CODECS = [['vp8', 'VP8'], ['vp09.00.31.08', 'VP9'], ['avc1.42001f', 'H.264'], ['hvc1.1.6.L93.B0', 'H.265'], ['av01.0.05M.08', 'AV1']];
    const FRAMES = 90;

    Lab.register({
        id: 'web-codecs',
        group: 'media',
        title: 'Encode and decode video',
        what: `Sends ${FRAMES} numbered pictures through the video chip or codec and back, checks that each one returned, and measures the speed.`,
        where: 'Chrome, Edge, Safari; Firefox on desktop.',
        docs: `${MDN}WebCodecs_API`,
        support: () => 'VideoEncoder' in window && 'VideoDecoder' in window ? 'ready' : 'no',
        render: ctx => {
            if (!('VideoEncoder' in window && 'VideoDecoder' in window)) return [];
            const W = 1280;
            const H = 720;
            const config = codec => ({ codec, width: W, height: H, bitrate: 2_500_000, framerate: 30 });
            const codec = select(CODECS, 'vp8', 'Codec');
            const canvas = h('canvas', { class: 'md-video', width: W, height: H, hidden: true });
            const status = note();
            Promise.all(CODECS.map(async ([id]) => (await within(3000, VideoEncoder.isConfigSupported(config(id)), null))?.supported)).then(can => {
                CODECS.forEach(([, name], i) => {
                    codec.options[i].disabled = !can[i];
                    codec.options[i].textContent = can[i] ? name : `${name}, not here`;
                });
                codec.selectedIndex = can.indexOf(true);
            });

            // The frame number is painted as eight black or white squares, so a decoded picture can prove which one it is.
            const squares = [...Array(8).keys()];
            function paint(g, n) {
                g.fillStyle = `hsl(${n * 4} 60% 40%)`;
                g.fillRect(0, 0, W, H);
                g.fillStyle = '#fff';
                g.beginPath();
                g.arc(W / 2 + 400 * Math.sin(n / 12), H / 2 + 180 * Math.cos(n / 9), 90, 0, 7);
                g.fill();
                for (const bit of squares) {
                    g.fillStyle = n >> bit & 1 ? '#fff' : '#000';
                    g.fillRect(bit * 48, 0, 48, 48);
                }
            }
            function readNumber(g) {
                return squares.reduce((n, bit) => n | (g.getImageData(bit * 48 + 24, 24, 1, 1).data[0] > 127) << bit, 0);
            }

            return [codec, ctx.button('Run', async () => {
                const name = CODECS.find(([id]) => id === codec.value)?.[1];
                if (!name) throw new Error('No codec here encodes this size');
                const source = new OffscreenCanvas(W, H).getContext('2d');
                const show = canvas.getContext('2d', { willReadFrequently: true });
                canvas.hidden = false;
                const seen = [];
                let bytes = 0;
                let keys = 0;
                let failure = null;
                const decoder = new VideoDecoder({
                    output: frame => {
                        show.drawImage(frame, 0, 0, W, H);
                        frame.close();
                        seen.push(readNumber(show));
                    },
                    error: err => { failure = err; }
                });
                const encoder = new VideoEncoder({
                    output: (chunk, meta) => {
                        if (meta?.decoderConfig) decoder.configure(meta.decoderConfig);
                        bytes += chunk.byteLength;
                        if (chunk.type === 'key') keys++;
                        if (decoder.state === 'configured') decoder.decode(chunk);
                    },
                    error: err => { failure = err; }
                });
                try {
                    encoder.configure(config(codec.value));
                    const started = performance.now();
                    for (let n = 0; n < FRAMES && !failure; n++) {
                        paint(source, n);
                        const frame = new VideoFrame(source.canvas, { timestamp: Math.round(n * 1e6 / 30), duration: Math.round(1e6 / 30) });
                        encoder.encode(frame, { keyFrame: n % 60 === 0 });
                        frame.close();
                        // Without waiting, the queue would hold every raw frame in memory.
                        while (!failure && encoder.encodeQueueSize + decoder.decodeQueueSize > 8) await pause(1);
                        if (n % 15 === 0) status.textContent = `${n} of ${FRAMES}`;
                    }
                    if (!failure) await encoder.flush();
                    if (!failure) await decoder.flush();
                    if (failure) throw failure;
                    const seconds = (performance.now() - started) / 1000;
                    const right = seen.filter((n, i) => n === i).length;
                    const text = `${FRAMES} frames of ${W} × ${H} through ${name} and back in ${seconds.toFixed(2)} s (${Math.round(FRAMES / seconds)} per second), ${kilobytes(bytes)}, ${plural(keys, 'key frame')}`;
                    status.textContent = text;
                    if (right !== FRAMES) throw new Error(`Only ${right} of ${FRAMES} frames came back in the right place`);
                    ctx.prove(`${text}, all in order`);
                } finally {
                    if (encoder.state !== 'closed') encoder.close();
                    if (decoder.state !== 'closed') decoder.close();
                }
            }, 'primary'), status, canvas];
        }
    });

    // ---- frame processing
    Lab.register({
        id: 'video-processing',
        group: 'media',
        stop: stopRow,
        title: 'Change live video',
        what: 'Takes every single frame out of a running video, changes it and puts it back, the way call apps blur backgrounds.',
        where: 'Chrome and Edge. Safari has it in workers only, which this demo does not use.',
        docs: `${MDN}Insertable_Streams_for_MediaStreamTrack_API`,
        support: () => 'MediaStreamTrackProcessor' in window && 'MediaStreamTrackGenerator' in window ? 'ready' : 'no',
        render: ctx => {
            if (!('MediaStreamTrackProcessor' in window && 'MediaStreamTrackGenerator' in window)) return [];
            const source = select([['test', 'Test picture'], ['camera', 'Camera']], 'test');
            const effect = select([['pixels', 'Pixels'], ['negative', 'Negative'], ['mirror', 'Mirror'], ['none', 'Unchanged']], 'pixels');
            const video = videoNode();
            const status = note();
            const paint = {
                pixels(g, frame, w, height) {
                    const small = 48;
                    g.imageSmoothingEnabled = false;
                    g.drawImage(frame, 0, 0, small, Math.round(small * height / w));
                    g.drawImage(g.canvas, 0, 0, small, Math.round(small * height / w), 0, 0, w, height);
                },
                negative(g, frame, w, height) { g.filter = 'invert(1)'; g.drawImage(frame, 0, 0, w, height); g.filter = 'none'; },
                mirror(g, frame, w, height) { g.setTransform(-1, 0, 0, 1, w, 0); g.drawImage(frame, 0, 0, w, height); g.resetTransform(); },
                none(g, frame, w, height) { g.drawImage(frame, 0, 0, w, height); }
            };
            return [runner(ctx, 'Start', async (end, own) => {
                const picture = source.value === 'test' ? testPicture() : null;
                const stream = picture ? picture.stream() : await capture({ video: { width: { ideal: 1280 } } });
                if (!own(() => {
                    picture?.stop();
                    stopTracks(stream);
                    video.srcObject = null;
                    video.hidden = true;
                    status.textContent = '';
                })) return;
                const [track] = stream.getVideoTracks();
                const output = new MediaStreamTrackGenerator({ kind: 'video' });
                const canvas = new OffscreenCanvas(2, 2);
                const g = canvas.getContext('2d');
                const stop = new AbortController();
                own(() => { stop.abort(); output.stop(); });
                let frames = 0;
                let busy = 0;
                let proven = false;
                track.addEventListener('ended', () => { if (!stop.signal.aborted) end(); });
                new MediaStreamTrackProcessor({ track }).readable.pipeThrough(new TransformStream({
                    transform(frame, controller) {
                        const began = performance.now();
                        const { displayWidth: w, displayHeight: height, timestamp } = frame;
                        if (canvas.width !== w || canvas.height !== height) Object.assign(canvas, { width: w, height });
                        paint[effect.value](g, frame, w, height);
                        frame.close();
                        controller.enqueue(new VideoFrame(canvas, { timestamp }));
                        frames++;
                        busy += performance.now() - began;
                    }
                }), { signal: stop.signal }).pipeTo(output.writable, { signal: stop.signal }).catch(err => {
                    if (stop.signal.aborted) return;
                    ctx.fail(err);
                    end();
                });
                video.srcObject = new MediaStream([output]);
                video.hidden = false;
                await video.play();
                own(countFrames(video, fps => {
                    const each = (busy / frames).toFixed(1);
                    status.textContent = `${fps} frames per second, ${each} ms of work each`;
                    if (!proven) ctx.prove(`${plural(frames, 'frame')} changed one by one (“${effect.selectedOptions[0].textContent}”), shown at ${fps} per second, ${each} ms each`);
                    proven = true;
                }));
            }), label('Source', source), label('Effect', effect), video, status];
        }
    });

    // ---- Web Audio
    // Runs on the audio thread. It counts its own blocks, which shows that the code ran there and not in the page.
    const WORKLET = `registerProcessor('pwa-lab-tone', class extends AudioWorkletProcessor {
        static get parameterDescriptors() { return [{ name: 'frequency', defaultValue: 440, minValue: 20, maxValue: 8000 }]; }
        constructor() {
            super();
            this.phase = 0; this.blocks = 0; this.on = true;
            this.port.onmessage = ({ data }) => { if (data === 'stop') this.on = false; else this.port.postMessage(this.blocks); };
        }
        process(inputs, [output], { frequency }) {
            this.blocks++;
            const [first] = output;
            for (let i = 0; i < first.length; i++) {
                this.phase = (this.phase + (frequency[i] ?? frequency[0]) / sampleRate) % 1;
                first[i] = Math.sin(this.phase * 2 * Math.PI) * .5;
            }
            for (const channel of output.slice(1)) channel.set(first);
            return this.on;
        }
    });`;

    Lab.register({
        id: 'web-audio',
        group: 'media',
        stop: stopRow,
        title: 'Own sound generator',
        what: 'A small synthesizer that runs in the audio thread. It is measured silently first, then you can play it.',
        where: 'All browsers.',
        docs: `${MDN}Web_Audio_API/Using_AudioWorklet`,
        support: () => 'AudioWorkletNode' in window && 'OfflineAudioContext' in window ? 'ready' : 'no',
        render: ctx => {
            if (!('AudioWorkletNode' in window && 'OfflineAudioContext' in window)) return [];
            const pitch = h('input', { type: 'range', min: '110', max: '1760', step: '1', value: '440' });
            const status = note();
            const load = async audio => {
                const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
                try { await audio.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
                return new AudioWorkletNode(audio, 'pwa-lab-tone', { numberOfInputs: 0, parameterData: { frequency: Number(pitch.value) } });
            };
            return [ctx.button('Measure', async () => {
                const wanted = Number(pitch.value);
                const audio = new OfflineAudioContext(1, 48000, 48000);
                (await load(audio)).connect(audio.destination);
                const began = performance.now();
                const samples = (await audio.startRendering()).getChannelData(0);
                const took = performance.now() - began;
                // The last sample lies exactly on the next wave's start, so rounding would decide whether it counts.
                let crossings = 1;
                for (let i = 1; i < samples.length - 1; i++) if (samples[i - 1] < 0 && samples[i] >= 0) crossings++;
                status.textContent = `Asked for ${wanted} Hz, measured ${crossings} Hz`;
                if (Math.abs(crossings - wanted) > 1) throw new Error(`Asked for ${wanted} Hz, but the sound has ${crossings} Hz`);
                ctx.prove(`One second at ${wanted} Hz computed in the audio thread in ${took.toFixed(0)} ms and counted: ${crossings} waves`);
            }, 'primary'), runner(ctx, 'Play', async (end, own) => {
                const audio = new AudioContext({ latencyHint: 'interactive' });
                own(() => audio.close());
                await audio.resume();
                const tone = await load(audio);
                const volume = new GainNode(audio, { gain: .25 });
                tone.connect(volume).connect(audio.destination);
                const change = () => tone.parameters.get('frequency').setTargetAtTime(Number(pitch.value), audio.currentTime, .02);
                pitch.addEventListener('input', change);
                status.textContent = `Playing, about ${Math.round((audio.baseLatency + (audio.outputLatency || 0)) * 1000)} ms behind`;
                own(() => {
                    pitch.removeEventListener('input', change);
                    tone.port.postMessage('stop');
                    status.textContent = '';
                });
            }), label('Pitch', pitch), status].map(node => node.tagName === 'LABEL' ? h('div', { class: 'md-panel' }, node) : node);
        }
    });

    // ---- media capabilities
    const FORMATS = [
        ['H.264', 'video/mp4; codecs="avc1.640033"'], ['H.265', 'video/mp4; codecs="hvc1.1.6.L153.B0"'],
        ['VP9', 'video/webm; codecs="vp09.00.51.08"'], ['AV1', 'video/mp4; codecs="av01.0.13M.08"']
    ];
    const SIZES = [['1080p', 1920, 1080, 30, 6e6], ['4K', 3840, 2160, 60, 25e6], ['8K', 7680, 4320, 60, 80e6]];

    Lab.register({
        id: 'media-capabilities',
        group: 'media',
        title: 'Which videos run smoothly',
        what: 'Asks the browser which formats and sizes this device can play without stutter, and which ones the video chip handles without draining the battery.',
        where: 'All browsers.',
        docs: `${MDN}Media_Capabilities_API`,
        support: () => 'mediaCapabilities' in navigator ? 'ready' : 'no',
        render: ctx => {
            if (!('mediaCapabilities' in navigator)) return [];
            const host = h('div', { class: 'md-panel' });
            return [ctx.button('Ask', async () => {
                const rows = [];
                let playable = 0;
                let efficient = 0;
                for (const [name, contentType] of FORMATS) {
                    const cells = await Promise.all(SIZES.map(async ([, width, height, framerate, bitrate]) => {
                        const answer = await navigator.mediaCapabilities.decodingInfo({ type: 'file', video: { contentType, width, height, framerate, bitrate } });
                        if (answer.supported) playable++;
                        if (answer.supported && answer.powerEfficient) efficient++;
                        return !answer.supported ? 'no' : !answer.smooth ? 'stutters' : answer.powerEfficient ? 'smooth, on the chip' : 'smooth';
                    }));
                    rows.push(h('tr', {}, h('th', { scope: 'row' }, name), ...cells.map(c => h('td', {}, c))));
                }
                host.replaceChildren(h('table', { class: 'md-table' }, h('thead', {}, h('tr', {}, h('th'), ...SIZES.map(([name, , , fps]) => h('th', { scope: 'col' }, `${name}, ${fps}/s`)))), h('tbody', {}, ...rows)));
                ctx.prove(`${playable} of ${FORMATS.length * SIZES.length} combinations of format and size playable, ${efficient} of them power efficient`);
            }, 'primary'), host];
        }
    });

    // ---- WebGPU
    const COUNT = 65536;
    const COMPUTE = `
        @group(0) @binding(0) var<storage, read_write> data: array<u32>;
        @compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
            var x = data[id.x];
            for (var i = 0u; i < 1000u; i++) { x = x * 1664525u + 1013904223u; }
            data[id.x] = x;
        }`;
    const DRAW = `
        @group(0) @binding(0) var<uniform> time: f32;
        struct Point { @builtin(position) at: vec4f, @location(0) colour: vec3f };
        @vertex fn corner(@builtin(vertex_index) i: u32) -> Point {
            let angle = f32(i) * 2.0944 + time;
            var colours = array(vec3f(.98, .45, .09), vec3f(.13, .77, .37), vec3f(.23, .51, .96));
            return Point(vec4f(cos(angle) * .45, sin(angle) * .8, 0, 1), colours[i]);
        }
        @fragment fn pixel(p: Point) -> @location(0) vec4f { return vec4f(p.colour, 1); }`;

    const TRIANGLE = 3 * Math.sqrt(3) / 4 * .45 * .8 / 4;

    // Draws one picture into memory and returns the share of pixels that are not black.
    async function covered(device, format, render) {
        const [width, height] = [640, 360];
        const texture = device.createTexture({ size: [width, height], format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
        const buffer = device.createBuffer({ size: width * height * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
        const commands = render(texture, 0);
        commands.copyTextureToBuffer({ texture }, { buffer, bytesPerRow: width * 4 }, [width, height]);
        device.queue.submit([commands.finish()]);
        await buffer.mapAsync(GPUMapMode.READ);
        const pixels = new Uint8Array(buffer.getMappedRange());
        let lit = 0;
        for (let i = 0; i < pixels.length; i += 4) if (pixels[i] + pixels[i + 1] + pixels[i + 2] > 60) lit++;
        return lit / (width * height);
    }

    Lab.register({
        id: 'webgpu',
        group: 'media',
        stop: stopRow,
        title: 'Compute and draw on the GPU',
        what: `Lets the graphics chip do ${COUNT.toLocaleString('en')} long calculations at once, compares every result with the processor’s, and draws a turning triangle.`,
        where: 'Chrome and Edge on Windows, macOS, ChromeOS, Android and some Linux systems; Safari from 26; Firefox on Windows and macOS.',
        docs: `${MDN}WebGPU_API`,
        support: async () => {
            if (!('gpu' in navigator)) return 'no';
            return await within(3000, navigator.gpu.requestAdapter(), null) ? 'ready' : ['no', 'The API is there, but the browser offers no graphics adapter for it. Chrome on Linux releases only some graphics chips.'];
        },
        render: ctx => {
            if (!('gpu' in navigator)) return [];
            const canvas = h('canvas', { class: 'md-video', width: 640, height: 360, hidden: true });
            const status = note();
            async function connect() {
                const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
                if (!adapter) throw new Error('No graphics adapter for WebGPU');
                const device = await adapter.requestDevice();
                device.addEventListener('uncapturederror', ({ error }) => ctx.fail(new Error(error.message)));
                return { adapter, device };
            }
            return [ctx.button('Compute', async () => {
                const { adapter, device } = await connect();
                try {
                    const start = Uint32Array.from({ length: COUNT }, (_, i) => i);
                    const size = start.byteLength;
                    const storage = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
                    const readback = device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
                    device.queue.writeBuffer(storage, 0, start);
                    const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module: device.createShaderModule({ code: COMPUTE }), entryPoint: 'main' } });
                    const bindings = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: storage } }] });
                    const began = performance.now();
                    const commands = device.createCommandEncoder();
                    const pass = commands.beginComputePass();
                    pass.setPipeline(pipeline);
                    pass.setBindGroup(0, bindings);
                    pass.dispatchWorkgroups(COUNT / 64);
                    pass.end();
                    commands.copyBufferToBuffer(storage, 0, readback, 0, size);
                    device.queue.submit([commands.finish()]);
                    await readback.mapAsync(GPUMapMode.READ);
                    const gpuTime = performance.now() - began;
                    const results = new Uint32Array(readback.getMappedRange());
                    const again = performance.now();
                    let wrong = 0;
                    for (let i = 0; i < COUNT; i++) {
                        let x = i;
                        for (let k = 0; k < 1000; k++) x = Math.imul(x, 1664525) + 1013904223 >>> 0;
                        if (x !== results[i]) wrong++;
                    }
                    const cpuTime = performance.now() - again;
                    const maker = list([adapter.info?.vendor, adapter.info?.architecture]);
                    status.textContent = `GPU${maker ? ` (${maker})` : ''} ${gpuTime.toFixed(1)} ms, processor ${cpuTime.toFixed(1)} ms`;
                    if (wrong) throw new Error(`${wrong} results differ from the processor’s`);
                    ctx.prove(`${COUNT.toLocaleString('en')} results computed on the GPU in ${gpuTime.toFixed(1)} ms, all equal to the processor’s (${cpuTime.toFixed(1)} ms)`);
                } finally { device.destroy(); }
            }, 'primary'), runner(ctx, 'Draw', async (end, own) => {
                const { device } = await connect();
                let running = true;
                if (!own(() => { running = false; device.destroy(); })) return;
                const format = navigator.gpu.getPreferredCanvasFormat();
                const surface = canvas.getContext('webgpu');
                surface.configure({ device, format, alphaMode: 'opaque' });
                canvas.hidden = false;
                const module = device.createShaderModule({ code: DRAW });
                const pipeline = await device.createRenderPipelineAsync({
                    layout: 'auto', vertex: { module, entryPoint: 'corner' }, fragment: { module, entryPoint: 'pixel', targets: [{ format }] }, primitive: { topology: 'triangle-list' }
                });
                const time = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
                const bindings = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: time } }] });
                function render(texture, now) {
                    device.queue.writeBuffer(time, 0, new Float32Array([now / 1500]));
                    const commands = device.createCommandEncoder();
                    const pass = commands.beginRenderPass({ colorAttachments: [{ view: texture.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }] });
                    pass.setPipeline(pipeline);
                    pass.setBindGroup(0, bindings);
                    pass.draw(3);
                    pass.end();
                    return commands;
                }
                const share = await covered(device, format, render);
                // A triangle in a circle keeps its area while it turns, so the share is known beforehand.
                if (Math.abs(share - TRIANGLE) > .01) throw new Error(`The triangle covers ${(share * 100).toFixed(1)} % of the picture instead of ${(TRIANGLE * 100).toFixed(1)} %`);
                ctx.prove(`Triangle drawn by the GPU and read back: it covers ${(share * 100).toFixed(1)} % of the picture, calculated were ${(TRIANGLE * 100).toFixed(1)} %`);
                let frame = 0;
                device.lost.then(({ message }) => { if (running) { ctx.line(`The GPU was lost: ${message}`, 'warn'); end(); } });
                (function draw(now = 0) {
                    device.queue.submit([render(surface.getCurrentTexture(), now).finish()]);
                    frame = requestAnimationFrame(draw);
                })();
                own(() => {
                    cancelAnimationFrame(frame);
                    surface.unconfigure();
                    canvas.hidden = true;
                });
            }), status, canvas];
        }
    });

    // ---- WebXR
    const immersive = mode => within(3000, navigator.xr?.isSessionSupported(mode), false);

    // Draws a ring of coloured cubes around the viewer, once per eye.
    function cubes(gl) {
        const shader = (type, code) => {
            const s = gl.createShader(type);
            gl.shaderSource(s, code);
            gl.compileShader(s);
            return s;
        };
        const program = gl.createProgram();
        gl.attachShader(program, shader(gl.VERTEX_SHADER, 'attribute vec3 p; uniform mat4 view, projection; uniform vec3 at; varying vec3 c; void main() { c = p + .5; gl_Position = projection * view * vec4(p * .3 + at, 1.); }'));
        gl.attachShader(program, shader(gl.FRAGMENT_SHADER, 'precision mediump float; varying vec3 c; uniform float glow; void main() { gl_FragColor = vec4(mix(vec3(.98, .45, .09), c, .5) + glow, 1.); }'));
        gl.linkProgram(program);
        const place = name => gl.getUniformLocation(program, name);
        const at = { view: place('view'), projection: place('projection'), at: place('at'), glow: place('glow') };
        const corners = [];
        for (const axis of [0, 1, 2]) {
            for (const side of [-.5, .5]) {
                for (const [u, v] of [[-.5, -.5], [.5, -.5], [.5, .5], [-.5, -.5], [.5, .5], [-.5, .5]]) {
                    const corner = [0, 0, 0];
                    corner[axis] = side;
                    corner[(axis + 1) % 3] = u;
                    corner[(axis + 2) % 3] = v;
                    corners.push(...corner);
                }
            }
        }
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(corners), gl.STATIC_DRAW);
        const p = gl.getAttribLocation(program, 'p');
        gl.enableVertexAttribArray(p);
        gl.vertexAttribPointer(p, 3, gl.FLOAT, false, 0, 0);
        return (view, projection, time, glow) => {
            gl.useProgram(program);
            gl.enable(gl.DEPTH_TEST);
            gl.uniformMatrix4fv(at.view, false, view);
            gl.uniformMatrix4fv(at.projection, false, projection);
            gl.uniform1f(at.glow, glow);
            for (let i = 0; i < 12; i++) {
                const angle = i / 12 * 2 * Math.PI + time / 8000;
                gl.uniform3f(at.at, 2 * Math.sin(angle), .3 * Math.sin(time / 900 + i), 2 * Math.cos(angle));
                gl.drawArrays(gl.TRIANGLES, 0, 36);
            }
        };
    }

    Lab.register({
        id: 'webxr',
        group: 'media',
        stop: stopRow,
        title: 'Virtual and augmented reality',
        what: 'Puts a ring of cubes around you, in a headset or, on an Android phone, into the camera picture of your room.',
        where: 'Chrome on Android phones with Google Play Services for AR, headset browsers, Chrome and Edge on Windows with a headset.',
        docs: `${MDN}WebXR_Device_API`,
        support: async () => {
            if (!('xr' in navigator)) return 'no';
            return (await Promise.all([immersive('immersive-vr'), immersive('immersive-ar')])).some(Boolean) ? 'ready' : ['no', 'The API is there, but no headset and no AR system is in reach.'];
        },
        init: ctx => navigator.xr?.addEventListener('devicechange', ctx.refresh),
        render: ctx => {
            if (!('xr' in navigator)) return [];
            const status = note('Looking for a headset or AR');
            const buttons = h('div', { class: 'md-panel' });
            const enter = (mode, name) => runner(ctx, `Enter ${name}`, async (end, own) => {
                const session = await navigator.xr.requestSession(mode, { optionalFeatures: ['local-floor'] });
                if (!own(() => session.end().catch(() => {}))) return;
                const gl = h('canvas').getContext('webgl', { xrCompatible: true, alpha: true });
                let frames = 0;
                let posed = 0;
                let glow = 0;
                session.addEventListener('end', () => {
                    if (posed) ctx.prove(`${name} session showed ${plural(frames, 'frame')}, head position known in ${posed} of them`);
                    else ctx.line('The session ended before a position was known', 'warn');
                    gl.getExtension('WEBGL_lose_context')?.loseContext();
                    end();
                });
                session.addEventListener('select', () => { glow = glow ? 0 : .3; });
                await gl.makeXRCompatible?.();
                const layer = new XRWebGLLayer(session, gl);
                session.updateRenderState({ baseLayer: layer });
                const space = await session.requestReferenceSpace('local');
                const draw = cubes(gl);
                session.requestAnimationFrame(function step(time, frame) {
                    session.requestAnimationFrame(step);
                    frames++;
                    const pose = frame.getViewerPose(space);
                    gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
                    gl.clearColor(0, 0, 0, mode === 'immersive-ar' ? 0 : 1);
                    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
                    if (!pose) return;
                    posed++;
                    for (const view of pose.views) {
                        const { x, y, width, height } = layer.getViewport(view);
                        gl.viewport(x, y, width, height);
                        draw(view.transform.inverse.matrix, view.projectionMatrix, time, glow);
                    }
                });
            }, `Leave ${name}`);
            Promise.all([immersive('immersive-vr'), immersive('immersive-ar')]).then(([vr, ar]) => {
                buttons.replaceChildren(...[vr && enter('immersive-vr', 'VR'), ar && enter('immersive-ar', 'AR')].filter(Boolean));
                status.textContent = vr || ar ? 'Tap or pull the trigger to light the cubes up.' : 'Nothing found. Connect a headset and reload, or open this page on an Android phone with AR.';
            });
            return [buttons, status];
        }
    });

    // ---- WebRTC
    Lab.register({
        id: 'webrtc',
        group: 'media',
        stop: stopRow,
        title: 'Direct connection (WebRTC)',
        what: 'Connects this page to itself the way two browsers connect in a call: measures delay and speed of the data channel and sends a video through. No server is involved.',
        where: 'All browsers.',
        docs: `${MDN}WebRTC_API/Using_data_channels`,
        support: () => 'RTCPeerConnection' in window ? 'ready' : 'no',
        render: ctx => {
            if (!('RTCPeerConnection' in window)) return [];
            const video = videoNode();
            const status = note();
            const MOST = 64 * 1024 * 1024;
            return [runner(ctx, 'Connect', async (end, own) => {
                const near = new RTCPeerConnection();
                const far = new RTCPeerConnection();
                const picture = testPicture();
                const stream = picture.stream();
                let open = true;
                own(() => {
                    open = false;
                    near.close();
                    far.close();
                    picture.stop();
                    stopTracks(stream);
                    video.srcObject = null;
                    video.hidden = true;
                    status.textContent = '';
                });
                near.onicecandidate = ({ candidate }) => far.addIceCandidate(candidate).catch(() => {});
                far.onicecandidate = ({ candidate }) => near.addIceCandidate(candidate).catch(() => {});
                far.ontrack = ({ track }) => {
                    video.srcObject = new MediaStream([track]);
                    video.hidden = false;
                    video.play().catch(() => {});
                };
                near.onconnectionstatechange = () => {
                    if (near.connectionState !== 'failed') return;
                    ctx.line('The connection failed', 'error');
                    end();
                };
                stream.getTracks().forEach(track => near.addTrack(track, stream));
                const channel = near.createDataChannel('lab');
                const closed = new Promise(resolve => { own(resolve); channel.addEventListener('close', resolve); });
                channel.binaryType = 'arraybuffer';
                const other = new Promise(resolve => { far.ondatachannel = ({ channel: c }) => resolve(c); });
                const opened = new Promise((resolve, reject) => { channel.onopen = resolve; setTimeout(reject, 10000, new Error('No connection within 10 s')); });
                await near.setLocalDescription();
                await far.setRemoteDescription(near.localDescription);
                await far.setLocalDescription();
                await near.setRemoteDescription(far.localDescription);
                await opened;
                const echo = await other;
                echo.binaryType = 'arraybuffer';

                echo.onmessage = ({ data }) => echo.send(data);
                const times = [];
                for (let i = 0; i < 20; i++) {
                    const began = performance.now();
                    const back = Promise.race([closed, new Promise(resolve => { channel.onmessage = ({ data }) => resolve(data); })]);
                    channel.send(`ping ${i}`);
                    const answer = await back;
                    if (!open) return;
                    if (answer !== `ping ${i}`) throw new Error('The echo came back changed');
                    times.push(performance.now() - began);
                }
                const delay = times.sort((a, b) => a - b)[10];

                status.textContent = 'Connected, now measuring the speed';
                const block = crypto.getRandomValues(new Uint8Array(16384));
                let sent = 0;
                let received = 0;
                let arrived = () => {};
                echo.onmessage = ({ data }) => { received += data.byteLength; arrived(); };
                channel.bufferedAmountLowThreshold = 1 << 20;
                const began = performance.now();
                while (open && sent < MOST && performance.now() - began < 3000) {
                    if (channel.bufferedAmount > 4 << 20) await Promise.race([closed, new Promise(resolve => { channel.onbufferedamountlow = resolve; })]);
                    if (open) channel.send(block);
                    sent += block.length;
                }
                await Promise.race([closed, new Promise(resolve => {
                    arrived = () => { if (received === sent) resolve(); };
                    arrived();
                })]);
                if (!open) return;
                const speed = received / 1e6 / ((performance.now() - began) / 1000);

                await pause(500);
                const stats = [...(await far.getStats()).values()];
                const inbound = stats.find(s => s.type === 'inbound-rtp' && s.kind === 'video');
                const codec = stats.find(s => s.id === inbound?.codecId)?.mimeType?.replace('video/', '');
                const text = `${delay < 1 ? 'under 1' : delay.toFixed(1)} ms there and back, ${kilobytes(received)} at ${speed.toFixed(0)} MB/s`;
                status.textContent = `${text}. Video: ${codec ?? 'unknown'}, ${inbound?.framesDecoded ?? 0} frames so far`;
                ctx.prove(`Data channel: ${text}${inbound?.framesDecoded ? `; video through ${codec}, ${inbound.framesDecoded} frames decoded` : ''}`);
            }, 'Disconnect'), status, video];
        }
    });
})();

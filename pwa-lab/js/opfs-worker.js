// Dedicated worker for the OPFS demo: createSyncAccessHandle() exists nowhere else.
onmessage = async ({ data: { megabytes } }) => {
    try {
        const root = await navigator.storage.getDirectory();
        const dir = await root.getDirectoryHandle('pwa-lab', { create: true });
        const handle = await (await dir.getFileHandle('speed-test.bin', { create: true })).createSyncAccessHandle();
        const size = 1024 * 1024;
        const block = new Uint8Array(size);
        // getRandomValues() takes at most 65536 bytes.
        for (let at = 0; at < size; at += 65536) crypto.getRandomValues(block.subarray(at, at + 65536));
        let result;
        try {
            const t0 = performance.now();
            for (let i = 0; i < megabytes; i++) {
                block[0] = i;
                handle.write(block, { at: i * size });
            }
            handle.flush();
            const t1 = performance.now();
            const back = new Uint8Array(size);
            let wrong = 0;
            for (let i = 0; i < megabytes; i++) {
                handle.read(back, { at: i * size });
                if (back[0] !== i || back[size - 1] !== block[size - 1]) wrong++;
            }
            const t2 = performance.now();
            result = { bytes: handle.getSize(), write: t1 - t0, read: t2 - t1, wrong };
            handle.truncate(0);
        } finally { handle.close(); }
        await dir.removeEntry('speed-test.bin');
        postMessage({ result });
    } catch (err) { postMessage({ error: `${err.name}: ${err.message}` }); }
};

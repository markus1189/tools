// Run: nix shell nixpkgs#nodejs --command node --test pwa-lab.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import vm from 'node:vm';

const ROOT = new URL('./pwa-lab/', import.meta.url);
const BASE = 'https://example.test/tools/pwa-lab/';
const read = path => readFileSync(new URL(path, ROOT), 'utf8');
const manifest = JSON.parse(read('manifest.webmanifest'));
const page = read('index.html');
const scripts = [...page.matchAll(/<script src="([^"]+)"/g)].map(m => m[1]);
const workerFiles = ['sw.js', 'sw-launch.js', 'sw-background.js', 'sw-offline.js'];
const sources = Object.fromEntries([...readdirSync(new URL('js/', ROOT)).map(f => `js/${f}`), ...workerFiles].map(f => [f, read(f)]));
const ids = Object.values(sources).flatMap(s => [...s.matchAll(/\bregister\(\{\s*id: '([^']+)'/g)].map(m => m[1]));

const inScope = url => new URL(url, BASE).href.startsWith(BASE);
const pngSize = path => {
    const png = readFileSync(new URL(path, ROOT));
    assert.equal(png.toString('latin1', 1, 4), 'PNG', path);
    return `${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`;
};

test('every image in the manifest exists and has the size it declares', () => {
    const images = [
        ...manifest.icons, ...manifest.screenshots,
        ...manifest.shortcuts.flatMap(s => s.icons),
        ...manifest.widgets.flatMap(w => [...w.icons, ...w.screenshots])
    ];
    assert.ok(images.length > 10);
    for (const { src, sizes } of images) {
        if (src.endsWith('.svg')) assert.ok(existsSync(new URL(src, ROOT)), src);
        else assert.equal(pngSize(src), sizes, src);
    }
});

test('launch URLs stay inside the scope and point at features that exist', () => {
    assert.equal(manifest.id, '/tools/pwa-lab/', 'a relative id would resolve to the origin root and collide with other tools');
    const urls = [
        manifest.start_url, manifest.share_target.action, manifest.note_taking.new_note_url, manifest.tab_strip.new_tab_button.url,
        ...manifest.shortcuts.map(s => s.url), ...manifest.file_handlers.map(f => f.action)
    ];
    for (const url of urls) {
        assert.ok(inScope(url), url);
        const hash = new URL(url, BASE).hash.slice(1);
        if (hash) assert.ok(ids.includes(hash), `${url}: no feature "${hash}"`);
    }
    for (const { url } of manifest.protocol_handlers) {
        assert.ok(inScope(url), url);
        assert.match(url, /#.*%s/, 'before the # the link would be sent to the web server');
    }
    for (const w of manifest.widgets) {
        for (const file of [w.ms_ac_template, w.data]) assert.doesNotThrow(() => JSON.parse(read(file)), file);
    }
});

test('feature ids are unique', () => {
    assert.ok(ids.length > 80, `only ${ids.length} found`);
    assert.deepEqual(ids.filter((id, i) => ids.indexOf(id) !== i), []);
});

test('the worker precaches what the page loads, and only files that exist', () => {
    const list = name => {
        const [, body] = sources['sw-offline.js'].match(new RegExp(`const ${name} = \\[([^\\]]*)\\]`));
        return [...body.matchAll(/'([^']+)'/g)].map(m => m[1]);
    };
    const precached = [...list('ESSENTIAL'), ...list('OPTIONAL')];
    assert.deepEqual(scripts.filter(s => !precached.includes(s)), []);
    for (const path of precached) assert.ok(existsSync(new URL(path === './' ? 'index.html' : path, ROOT)), path);
});

// The origin is shared with every other tool, so a careless reset or lookup destroys or leaks their data.
test('no script reaches for data of the whole origin', () => {
    const forbidden = {
        'localStorage.clear': /localStorage\.clear\(/,
        'caches.match without a cache name': /\bcaches\.match\(/,
        'serviceWorker.ready': /serviceWorker\.ready\b/,
        'getRegistration()': /\bgetRegistration\(/,
        'indexedDB.databases': /indexedDB\.databases\(/,
        'window.pushManager': /\bwindow\.pushManager\b/,
        'HTML from strings': /\b(?:innerHTML|outerHTML)\s*\+?=[^=]|\binsertAdjacentHTML\(/
    };
    for (const [file, text] of Object.entries(sources)) {
        const code = text.replace(/^\s*\/\/.*$/gm, '');
        for (const [what, pattern] of Object.entries(forbidden)) assert.ok(!pattern.test(code), `${file}: ${what}`);
    }
});

// ---- Web Push. A wrong byte here fails silently: the push service accepts it and the browser drops it.
const WebPush = (() => {
    const context = vm.createContext({ crypto, TextEncoder, btoa, atob, URL });
    vm.runInContext(sources['js/webpush.js'], context, { filename: 'webpush.js' });
    return context.WebPush;
})();

// RFC 8291, section 5 and appendix A
const RFC = {
    text: 'When I grow up, I want to be a watermelon',
    auth: 'BTBZMqHH6r4Tts7J_aSIgg', // gitleaks:allow, published in the RFC
    receiver: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
    senderPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
    sender: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
    salt: 'DGv6ra1nlYgDCS1FRnbzlw',
    body: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN'
};
const receiver = { p256dh: WebPush.fromBase64Url(RFC.receiver), auth: WebPush.fromBase64Url(RFC.auth) };

async function rfcSender() {
    const curve = { name: 'ECDH', namedCurve: 'P-256' };
    const point = WebPush.fromBase64Url(RFC.sender);
    const [x, y] = [point.slice(1, 33), point.slice(33)].map(WebPush.toBase64Url);
    return {
        privateKey: await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x, y, d: RFC.senderPrivate }, curve, false, ['deriveBits']),
        publicKey: await crypto.subtle.importKey('raw', point, curve, true, [])
    };
}

test('push encryption matches the example in RFC 8291', async () => {
    const body = await WebPush.encrypt(RFC.text, receiver, { sender: await rfcSender(), salt: WebPush.fromBase64Url(RFC.salt) });
    assert.equal(WebPush.toBase64Url(body), RFC.body);
});

test('a push message may fill one record and no more', async () => {
    assert.equal((await WebPush.encrypt('x'.repeat(WebPush.MAX_MESSAGE), receiver)).length, 4096);
    await assert.rejects(WebPush.encrypt('x'.repeat(WebPush.MAX_MESSAGE + 1), receiver), { name: 'RangeError' });
});

test('the VAPID header carries a valid signature for the push service', async () => {
    const keys = await WebPush.generateKeys();
    const { headers } = await WebPush.request(
        { endpoint: 'https://push.example.net/push/abc?x=1', keys: { p256dh: RFC.receiver, auth: RFC.auth } },
        RFC.text, keys, { subject: 'https://example.test/' });
    const [, head, claims, signature, key] = headers.Authorization.match(/^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/);
    const { aud, exp, sub } = JSON.parse(Buffer.from(claims, 'base64url'));
    assert.equal(aud, 'https://push.example.net');
    assert.equal(sub, 'https://example.test/');
    assert.ok(exp > Date.now() / 1000 && exp <= Date.now() / 1000 + 24 * 3600, 'RFC 8292 allows at most 24 hours');
    const algorithm = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
    const publicKey = await crypto.subtle.importKey('raw', Buffer.from(key, 'base64url'), algorithm, false, ['verify']);
    assert.ok(await crypto.subtle.verify(algorithm, publicKey, Buffer.from(signature, 'base64url'), Buffer.from(`${head}.${claims}`)));
    assert.equal(keys.privateKey.extractable, false);
});

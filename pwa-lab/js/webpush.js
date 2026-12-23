// RFC 8291 (encryption) and RFC 8292 (VAPID) on WebCrypto alone. Touches no global while loading, so Node can load it in vm.
var WebPush = (() => {
    const RECORD = 4096;
    const HEADER = 86;                       // salt 16, record size 4, key length 1, sender key 65
    const MAX_MESSAGE = RECORD - HEADER - 17;  // delimiter 1, AES-GCM tag 16

    const bytes = text => new TextEncoder().encode(text);

    function join(...parts) {
        const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
        let at = 0;
        for (const p of parts) { out.set(p, at); at += p.length; }
        return out;
    }

    const base64 = data => btoa(Array.from(new Uint8Array(data), b => String.fromCharCode(b)).join(''));
    const toBase64Url = data => base64(data).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
    const fromBase64Url = text =>
        Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));

    const sameKey = (a, b) => !!a && !!b && toBase64Url(a) === toBase64Url(b);

    // Not extractable: the browser can sign with the private key, but no script can read it.
    async function generateKeys() {
        const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
        return { privateKey: pair.privateKey, publicKey: new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)) };
    }

    // subject is optional in RFC 8292. Apple refuses mailto: on localhost, https URLs pass everywhere.
    async function authorization(keys, endpoint, { subject, expires = Math.floor(Date.now() / 1000) + 12 * 3600 } = {}) {
        const claims = { aud: new URL(endpoint).origin, exp: expires, ...(subject && { sub: subject }) };
        const unsigned = [{ typ: 'JWT', alg: 'ES256' }, claims].map(o => toBase64Url(bytes(JSON.stringify(o)))).join('.');
        const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, bytes(unsigned));
        return `vapid t=${unsigned}.${toBase64Url(signature)}, k=${toBase64Url(keys.publicKey)}`;
    }

    async function hkdf(salt, secret, info, length) {
        const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
        return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
    }

    // receiver: { p256dh, auth } as bytes. sender ({ privateKey, publicKey } as CryptoKey) and salt are for test vectors only.
    async function encrypt(message, receiver, { sender, salt = crypto.getRandomValues(new Uint8Array(16)) } = {}) {
        const plain = typeof message === 'string' ? bytes(message) : message;
        if (plain.length > MAX_MESSAGE) throw new RangeError(`A push message holds ${MAX_MESSAGE} bytes, this one has ${plain.length}`);
        const curve = { name: 'ECDH', namedCurve: 'P-256' };
        sender ??= await crypto.subtle.generateKey(curve, false, ['deriveBits']);
        const senderKey = new Uint8Array(await crypto.subtle.exportKey('raw', sender.publicKey));
        const receiverKey = await crypto.subtle.importKey('raw', receiver.p256dh, curve, false, []);
        const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: receiverKey }, sender.privateKey, 256));
        const secret = await hkdf(receiver.auth, shared, join(bytes('WebPush: info\0'), receiver.p256dh, senderKey), 32);
        const contentKey = await hkdf(salt, secret, bytes('Content-Encoding: aes128gcm\0'), 16);
        const iv = await hkdf(salt, secret, bytes('Content-Encoding: nonce\0'), 12);
        const key = await crypto.subtle.importKey('raw', contentKey, 'AES-GCM', false, ['encrypt']);
        const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, join(plain, new Uint8Array([2])));
        const recordSize = new Uint8Array(4);
        new DataView(recordSize.buffer).setUint32(0, RECORD);
        return join(salt, recordSize, new Uint8Array([senderKey.length]), senderKey, new Uint8Array(sealed));
    }

    // subscription: a PushSubscription or its toJSON(). The result goes to fetch(url, rest) or to curl().
    async function request(subscription, message, keys, options = {}) {
        const { ttl = 60, urgency = 'high', topic, contentType = 'application/octet-stream', subject, expires, sender, salt } = options;
        const { endpoint, keys: receiver } = subscription.toJSON?.() ?? subscription;
        const body = await encrypt(typeof message === 'string' ? message : JSON.stringify(message),
            { p256dh: fromBase64Url(receiver.p256dh), auth: fromBase64Url(receiver.auth) }, { sender, salt });
        return {
            url: endpoint,
            method: 'POST',
            headers: {
                Authorization: await authorization(keys, endpoint, { subject, expires }),
                TTL: String(ttl),
                Urgency: urgency,
                'Content-Encoding': 'aes128gcm',
                'Content-Type': contentType,
                ...(topic && { Topic: topic })
            },
            body
        };
    }

    const quote = text => `'${text.replaceAll("'", String.raw`'\''`)}'`;

    function curl({ url, method, headers, body }) {
        return [
            `printf %s ${quote(base64(body))} | base64 -d | curl -sS -i -X ${method} ${quote(url)}`,
            ...Object.entries(headers).map(([k, v]) => `-H ${quote(`${k}: ${v}`)}`),
            '--data-binary @-'
        ].join(' \\\n  ');
    }

    return { MAX_MESSAGE, toBase64Url, fromBase64Url, sameKey, generateKeys, authorization, encrypt, request, curl };
})();

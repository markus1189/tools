// Barcode Wallet - Service Worker. Network first, so a deploy shows on the next load; the cache serves offline.
const CACHE_NAME = 'barcode-wallet-v2';
const PAGE = './barcode-wallet.html';
const CDN = 'https://cdn.jsdelivr.net/npm/';

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll([
    PAGE,
    CDN + 'jsbarcode@3.11.6/dist/JsBarcode.all.min.js',
    CDN + 'qrcode-generator@1.4.4/qrcode.min.js',
    CDN + 'html5-qrcode@2.3.8/html5-qrcode.min.js'
  ])).then(() => self.skipWaiting()));
});

// Cache Storage is shared by every tool on this origin: only ever delete our own.
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(names => Promise.all(names.filter(n => n.startsWith('barcode-wallet-') && n !== CACHE_NAME).map(n => caches.delete(n))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET' || !request.url.startsWith('http')) return;
  event.respondWith(caches.open(CACHE_NAME).then(async cache => {
    try {
      const response = await fetch(request);
      if (response.ok) cache.put(request, response.clone());
      return response;
    } catch (error) {
      const cached = await cache.match(request, { ignoreSearch: request.mode === 'navigate' });
      if (cached) return cached;
      throw error;
    }
  }));
});

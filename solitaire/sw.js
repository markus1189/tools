// Network first, so a new version shows on the next load; the cache serves offline, and
// also where the network takes longer than WAIT_MS.
const PREFIX = 'solitaire-';
const CACHE = PREFIX + 'v1';
const PAGE = './index.html';
const FILES = [PAGE, './manifest.webmanifest', './icon-192.png', './icon-512.png'];
const OWN = new Set(FILES.map(f => new URL(f, self.location.href).pathname));
const WAIT_MS = 3000;

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(FILES)).then(() => self.skipWaiting()));
});

// Cache Storage is shared by every tool on this origin: only ever delete our own.
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(names => Promise.all(names.filter(n => n.startsWith(PREFIX) && n !== CACHE).map(n => caches.delete(n))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  // The folder's own address is the same page.
  if (url.pathname.endsWith('/')) url.pathname += 'index.html';
  // The sync server is another origin or another path: never answered from here.
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || !OWN.has(url.pathname)) return;
  // Without the query: ?game=... names a deal, not another page.
  const key = url.origin + url.pathname;
  const fresh = fetch(event.request).then(async response => {
    if (response.ok) await (await caches.open(CACHE)).put(key, response.clone());
    return response;
  });
  event.waitUntil(fresh.catch(() => undefined));
  event.respondWith((async () => {
    const cached = await (await caches.open(CACHE)).match(key);
    if (!cached) return fresh;
    const late = new Promise(resolve => setTimeout(resolve, WAIT_MS, cached));
    return Promise.race([fresh.then(r => (r.ok ? r : cached), () => cached), late]);
  })());
});

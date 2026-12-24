const CACHE = 'einkaufszettel-383d4e22c84a';
const FILES = ['./', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys()
  .then(ks => Promise.all(ks.filter(k => k.startsWith('einkaufszettel-') && k !== CACHE).map(k => caches.delete(k))))
  .then(() => self.clients.claim())));
// Cache first: supermarkets have bad reception. The query (Android share target) can hold a list
// link, so it must not reach the server: opening the app is always answered with the plain './'.
// Only the app itself: agent.md answered with './' would run the app under that address, and it
// would then share links to agent.md#l=….
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || !u.href.startsWith(self.registration.scope)) return;
  const home = new URL(self.registration.scope).pathname, nav = e.request.mode === 'navigate';
  if (nav && u.pathname !== home && u.pathname !== home + 'index.html') return;
  const key = nav ? self.registration.scope : e.request;
  e.respondWith(caches.open(CACHE).then(async c => {
    const hit = await c.match(key);
    if (hit) return hit;
    // Other pages on this origin can delete the cache, so refill it instead of only passing through.
    const res = await fetch(key, { cache: 'no-cache' });
    if (res.ok) c.put(key, res.clone());
    return res;
  }));
});

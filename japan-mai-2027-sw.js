// Built by work/package.sh. This file is public: nothing about the trip may be written in here.
const PAGE = './japan-mai-2027.html';
const PAGE_SHA = '508d48e05391eee1a58f1874531caa6634eb1d013a2fa62b9bba96036d65e52d';
const BUILD = 'aa37ef883c2a';
const CDN = [
  [
    "https://cdn.jsdelivr.net/npm/@fontsource-variable/inter@5.3.0/index.min.css",
    "sha384-HDu4YGE7To1roHupeKibUXVg1XiLuijSqY9/dVFtGCf5SSb557E5zeQqZ3JPnQTd"
  ],
  [
    "https://cdn.jsdelivr.net/npm/@fontsource/shippori-mincho@5.3.0/latin-500.css",
    "sha384-vjiGWzMVBXIO6cd4+djvz/TbELjjSkVbZaUpIhKS5/XEdmA3hD0its4U/yM60/d+"
  ],
  [
    "https://cdn.jsdelivr.net/npm/@fontsource/shippori-mincho@5.3.0/latin-700.css",
    "sha384-vHsLmVv03zvWGiO4ALvtJhduE0s762+BMS3e0e54KG94fQ5WIvmhvmLSMprDOEtQ"
  ],
  [
    "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css",
    "sha384-sHL9NAb7lN7rfvG5lfHpm643Xkcjzp4jFvuavGOndn6pjVqS6ny56CAt3nsEVT4H"
  ],
  [
    "https://cdn.jsdelivr.net/npm/htm@3.1.1/preact/standalone.module.js",
    "sha384-StNNHifqKmppGEDNqrv+YtX8PD3mhAhLtNbioQ4QxbPNqaTnktcDjsIPGjcDoiKa"
  ],
  [
    "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js",
    "sha384-cxOPjt7s7Iz04uaHJceBmS+qpjv2JkIHNVcuOrM+YHwZOmJGBXI00mdUXEq65HTH"
  ]
];
const PREFIX = 'japan-mai-2027-';
const PAGES = PREFIX + 'page-' + PAGE_SHA.slice(0, 12);
const LIBS = PREFIX + 'libs-66cf492fff46';
const PHOTOS = PREFIX + 'photos';  // filled by the page: the photo list would give the route away here
const HOSTS = ['cdn.jsdelivr.net', 'unpkg.com', 'thumb.wikimedia.org', 'upload.wikimedia.org'];

async function putPage() {
  // The query gets past the Pages CDN, whose edges can still hold the previous page for minutes after a deploy.
  const res = await fetch(PAGE + '?v=' + PAGE_SHA.slice(0, 12), { cache: 'no-store' });
  const buf = await res.arrayBuffer();
  const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map(b => b.toString(16).padStart(2, '0')).join('');
  if (!res.ok || sha !== PAGE_SHA) throw new Error('page does not match this worker');  // install fails, next visit retries
  await (await caches.open(PAGES)).put(PAGE, new Response(buf, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }));
}
async function putLibs() {
  const cache = await caches.open(LIBS);
  const add = async (url, integrity) => {
    if (await cache.match(url)) return;
    const res = await fetch(url, { mode: 'cors', ...(integrity && { integrity }) });
    if (!res.ok) throw new Error(url + ' ' + res.status);
    await cache.put(url, res);
  };
  await Promise.all(CDN.map(([url, integrity]) => add(url, integrity)));
  // Fonts and Leaflet's images are only named inside the stylesheets. System fonts do as a fallback, so no failure here.
  await Promise.allSettled(CDN.filter(([url]) => url.endsWith('.css')).map(async ([url]) => {
    const css = await (await cache.match(url)).text();
    const files = [...css.matchAll(/url\(["']?([^)"']+)/g)].map(m => m[1]).filter(f => /-latin(-ext)?-[^/]*\.woff2$|\.png$/.test(f));
    await Promise.allSettled(files.map(f => add(new URL(f, url).href)));
  }));
}
self.addEventListener('install', e => e.waitUntil(Promise.all([putPage(), putLibs()]).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys()
  .then(ks => Promise.all(ks.filter(k => k.startsWith(PREFIX) && ![PAGES, LIBS, PHOTOS].includes(k)).map(k => caches.delete(k))))
  .then(() => self.clients.claim())));

self.addEventListener('message', e => { if (e.data === 'build') e.ports[0].postMessage(BUILD); });

const cached = async (key, names) => {
  for (const n of names) {
    const hit = await caches.match(key, { cacheName: n, ignoreVary: true });
    if (hit) return hit;
  }
};
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET') return;
  if (r.mode === 'navigate') {
    if (u.origin === location.origin && u.pathname === new URL(PAGE, location).pathname)
      e.respondWith(cached(PAGE, [PAGES]).then(hit => hit || fetch(PAGE, { cache: 'no-cache' })));
  } else if (HOSTS.includes(u.hostname) && r.cache !== 'no-cache') {
    // no-cache = the page filling PHOTOS. Answered here, that row of requests would keep a new worker waiting.
    e.respondWith(cached(r.url, [LIBS, PHOTOS]).then(hit => hit || fetch(r)));
  }
});

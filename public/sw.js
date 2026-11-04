// WeChMap service worker: offline app shell + habitat data, cached weather and viewed map tiles.
const VERSION = 'v1';
const SHELL = `wechmap-shell-${VERSION}`;
const DATA = `wechmap-data-${VERSION}`;
const TILES = `wechmap-tiles-${VERSION}`;
const MAX_TILES = 1500;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL)
      .then((c) => c.addAll(['./', './index.html', './manifest.webmanifest', './icons/icon.svg']))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => !k.endsWith(VERSION)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

const isTile = (url) =>
  /tile\.openstreetmap\.org|tile\.opentopomap\.org|arcgisonline\.com\/ArcGIS\/rest\/services\/World_Imagery/.test(url.href);

async function trim(cacheName, max) {
  const c = await caches.open(cacheName);
  const keys = await c.keys();
  for (let i = 0; i < keys.length - max; i++) await c.delete(keys[i]);
}

async function staleWhileRevalidate(req, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(req);
  const net = fetch(req)
    .then((res) => {
      if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone());
      return res;
    })
    .catch(() => hit);
  return hit || net;
}

async function cacheFirst(req, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res && (res.ok || res.type === 'opaque')) {
    cache.put(req, res.clone());
    trim(cacheName, MAX_TILES);
  }
  return res;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin) {
    if (req.mode === 'navigate') {
      // network first for the page so updates arrive, fall back to cached shell offline
      event.respondWith(
        fetch(req)
          .then((res) => {
            if (res.ok) {
              const copy = res.clone();
              caches.open(SHELL).then((c) => c.put('./index.html', copy));
            }
            return res;
          })
          .catch(() => caches.match('./index.html').then((r) => r || caches.match('./'))),
      );
      return;
    }
    event.respondWith(staleWhileRevalidate(req, url.pathname.includes('/data/') ? DATA : SHELL));
    return;
  }
  if (isTile(url)) {
    event.respondWith(cacheFirst(req, TILES));
  }
  // APIs (Open-Meteo, GBIF, SoilGrids) go straight to the network; the app caches weather itself.
});

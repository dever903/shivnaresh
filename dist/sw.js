const CACHE_NAME = 'sn-pwa-v2';
const SHELL_ASSETS = [
  '/manifest.webmanifest',
  '/pwa-192.png',
  '/pwa-512.png',
  '/apple-touch-icon.png',
  '/pixeljadu-logo.png',
];

function isCacheableImageRequest(url) {
  if (
    url.pathname.startsWith('/models/') ||
    url.pathname.startsWith('/garment-options/') ||
    url.pathname.startsWith('/api/models/asset')
  ) {
    return true;
  }
  return url.hostname === 'res.cloudinary.com' || url.hostname === 'i.ibb.co';
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_ASSETS).catch(() => { }))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Never intercept API mutations, auth, or live data endpoints (except cached model assets)
  if (url.pathname.startsWith('/api/') && !url.pathname.startsWith('/api/models/asset')) return;

  // Navigation requests: network-first so updates always land immediately without stale JS
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(() => caches.match('/') || caches.match('/index.html'))
    );
    return;
  }

  // Static PWA shell assets & garment option thumbnails: cache-first
  if (url.origin === self.location.origin && SHELL_ASSETS.includes(url.pathname)) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const hit = await cache.match(request);
        if (hit) return hit;
        const res = await fetch(request);
        if (res.ok) void cache.put(request, res.clone());
        return res;
      })
    );
    return;
  }

  if (!isCacheableImageRequest(url)) return;

  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const cached = await cache.match(request);
      if (cached) return cached;

      const res = await fetch(request);
      const ct = res.headers.get('content-type') || '';
      if (
        res.ok &&
        (res.type === 'basic' || res.type === 'cors') &&
        !ct.includes('text/html') &&
        !ct.includes('application/json')
      ) {
        void cache.put(request, res.clone());
      }
      return res;
    })
  );
});

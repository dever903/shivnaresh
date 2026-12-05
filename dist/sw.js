const CACHE_NAME = 'sn-image-assets-v1';

function isCacheableImageRequest(url) {
  if (url.pathname.startsWith('/models/') || url.pathname.startsWith('/api/models/asset')) {
    return true;
  }
  return url.hostname === 'res.cloudinary.com' || url.hostname === 'i.ibb.co';
}

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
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

const assets = __PRECACHE_ASSETS__;
const prefix = `mc-mapper:${self.registration.scope}:`;
const cacheName = `${prefix}__PRECACHE_VERSION__`;
const assetUrls = new Set(assets.map(({ path }) => new URL(path, self.registration.scope).href));
const indexUrl = new URL('./', self.registration.scope).href;
const indexPath = new URL('index.html', self.registration.scope).pathname;

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    try {
      await cache.addAll(assets.map(({ path, integrity }) =>
        new Request(new URL(path, self.registration.scope), { cache: 'reload', integrity })));
    } catch (error) {
      await caches.delete(cacheName);
      throw error;
    }
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name.startsWith(prefix) && name !== cacheName)
      .map((name) => caches.delete(name)));
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  const scope = new URL(self.registration.scope);
  if (url.origin !== scope.origin) return;
  if (/^\/(?:api|auth)(?:\/|$)/.test(url.pathname)) return;
  const isNavigation = request.mode === 'navigate' &&
    (url.pathname === scope.pathname || url.pathname === indexPath);
  url.search = '';
  url.hash = '';
  const key = isNavigation ? indexUrl : url.href;
  if (!isNavigation && !assetUrls.has(key)) return;
  event.respondWith(caches.open(cacheName).then(async (cache) => {
    const response = await cache.match(key);
    return response ?? fetch(request);
  }));
});

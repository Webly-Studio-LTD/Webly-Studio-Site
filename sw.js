/* Web-ly Portal service worker.
   Goal: make the portal installable and let the app shell open offline —
   WITHOUT ever caching authenticated data or breaking sign-in.

   Rules:
   - Only GET requests are ever considered; writes pass straight through.
   - /api/* and Supabase are network-only (never cached) — they carry auth
     and live CRM data, so a cached copy would be wrong or stale.
   - The document (navigations) is network-first, falling back to the cached
     shell only when offline, so a fresh deploy is always picked up online.
   - Static third-party assets (Google Fonts, the Chart.js CDN) are
     stale-while-revalidate for fast, offline-tolerant loads.
   Bump CACHE when the shell URL list changes to retire old caches. */
const CACHE = 'webly-portal-v1';
const SHELL_URL = '/portal';
const ASSET_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com', 'cdn.jsdelivr.net'];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE).then((c) => c.add(SHELL_URL).catch(() => {}))
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;                       // never touch writes
  let url;
  try { url = new URL(req.url); } catch { return; }

  // Live, authenticated data — always straight to the network, never cached.
  if (url.pathname.startsWith('/api/') || url.hostname.endsWith('.supabase.co')) return;

  // App document: network-first so deploys are picked up; cached shell offline.
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const fresh = await fetch(req);
        const cache = await caches.open(CACHE);
        cache.put(SHELL_URL, fresh.clone()).catch(() => {});
        return fresh;
      } catch {
        return (await caches.match(SHELL_URL)) || (await caches.match(req)) || Response.error();
      }
    })());
    return;
  }

  // Static third-party assets: serve cached immediately, refresh in the background.
  if (ASSET_HOSTS.includes(url.hostname)) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const cached = await cache.match(req);
      const network = fetch(req).then((res) => {
        if (res && res.ok) cache.put(req, res.clone()).catch(() => {});
        return res;
      }).catch(() => cached);
      return cached || network;
    })());
  }
  // Everything else falls through to the network by default.
});

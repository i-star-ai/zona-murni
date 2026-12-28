/*
 * Service Worker untuk Peta Zona Waktu Murni Dunia (15°)
 * Strategi cache:
 * - Navigasi HTML: Network-First dengan fallback ke cache ./index.html / ./
 * - App shell & aset lokal: Stale-While-Revalidate
 * - Script CDN yang dikunci versinya: Cache-First
 * - Data GeoJSON / TopoJSON: Cache-First (hanya simpan respons OK non-opaque)
 * - ne_10m_time_zones.geojson (~3,4 MB): tidak di-precache agar hemat kuota,
 *   melainkan disimpan otomatis saat pengguna pertama kali mengaktifkan Overlay Politik.
 */

const CACHE_PREFIX = 'zona-murni-';
const STATIC_CACHE = `${CACHE_PREFIX}static-v1`;
const DATA_CACHE = `${CACHE_PREFIX}data-v1`;
const FONT_CACHE = `${CACHE_PREFIX}fonts-v1`;
const ACTIVE_CACHES = [STATIC_CACHE, DATA_CACHE, FONT_CACHE];

const SHELL_URLS = [
  './',
  './index.html',
  './manifest.json',
  './icon.svg',
];

const OPTIONAL_ICON_URLS = [
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png',
];

const PINNED_SCRIPT_URLS = [
  'https://cdn.tailwindcss.com/3.4.17',
  'https://cdn.jsdelivr.net/npm/d3@7.9.2/dist/d3.min.js',
  'https://cdn.jsdelivr.net/npm/topojson-client@3.1.0/dist/topojson-client.min.js',
];

const WORLD_ATLAS_PRECACHE_URL = 'https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/countries-110m.json';

function isPinnedScriptUrl(url) {
  return (
    url.startsWith('https://cdn.tailwindcss.com/3.4.17') ||
    url.startsWith('https://cdn.jsdelivr.net/npm/d3@7.9.2/') ||
    url.startsWith('https://cdn.jsdelivr.net/npm/topojson-client@3.1.0/')
  );
}

function isGeoDataUrl(url) {
  return (
    url.includes('world-atlas@2.0.2/countries-110m.json') ||
    url.includes('ne_10m_time_zones.geojson')
  );
}

function isFontCssUrl(url) {
  return url.startsWith('https://fonts.googleapis.com/');
}

function isFontFileUrl(url) {
  return url.startsWith('https://fonts.gstatic.com/');
}

async function fetchAndStoreScript(cache, url, forceReload) {
  const opts = forceReload ? { cache: 'reload' } : {};
  try {
    const resp = await fetch(new Request(url, { mode: 'cors', ...opts }));
    if (resp && resp.ok) {
      await cache.put(url, resp.clone());
      return true;
    }
  } catch (_) {
    // Jika CORS ditolak di jaringan/edge tertentu, coba fallback no-cors untuk tag <script>
  }

  try {
    const respOpaque = await fetch(new Request(url, { mode: 'no-cors', ...opts }));
    if (respOpaque && (respOpaque.ok || respOpaque.type === 'opaque')) {
      await cache.put(url, respOpaque.clone());
      return true;
    }
  } catch (_) {
    return false;
  }
  return false;
}

async function fetchAndStoreOk(cache, url, forceReload) {
  try {
    const opts = forceReload ? { cache: 'reload' } : {};
    const resp = await fetch(new Request(url, opts));
    if (resp && resp.ok && !resp.redirected && resp.type !== 'opaque') {
      await cache.put(url, resp.clone());
      return true;
    }
  } catch (_) {
    return false;
  }
  return false;
}

async function precacheApp(forceReload) {
  const staticCache = await caches.open(STATIC_CACHE);
  const dataCache = await caches.open(DATA_CACHE);

  const shellTasks = SHELL_URLS.map((url) => fetchAndStoreOk(staticCache, url, forceReload));
  const iconTasks = OPTIONAL_ICON_URLS.map((url) => fetchAndStoreOk(staticCache, url, forceReload));
  const scriptTasks = PINNED_SCRIPT_URLS.map((url) => fetchAndStoreScript(staticCache, url, forceReload));
  const dataTasks = [fetchAndStoreOk(dataCache, WORLD_ATLAS_PRECACHE_URL, forceReload)];

  const results = await Promise.all([...shellTasks, ...iconTasks, ...scriptTasks, ...dataTasks]);
  let updated = 0;
  let failed = 0;
  for (const ok of results) {
    if (ok) updated++;
    else failed++;
  }
  return { ok: updated > 0, updated, failed };
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    precacheApp(false).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter((name) => name.startsWith(CACHE_PREFIX) && !ACTIVE_CACHES.includes(name))
            .map((name) => caches.delete(name))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  const data = event.data || {};
  const port = event.ports && event.ports[0];

  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }

  if (data.type === 'REFRESH_SHELL') {
    event.waitUntil(
      precacheApp(true).then((summary) => {
        if (port) port.postMessage(summary);
      })
    );
    return;
  }

  if (data.type === 'CLEAR_CACHES') {
    event.waitUntil(
      caches
        .keys()
        .then((names) =>
          Promise.all(names.filter((name) => name.startsWith(CACHE_PREFIX)).map((name) => caches.delete(name)))
        )
        .then(() => {
          if (port) port.postMessage({ ok: true });
        })
    );
  }
});

async function handleNavigationRequest(request) {
  const staticCache = await caches.open(STATIC_CACHE);
  try {
    const netResp = await fetch(request);
    if (netResp && netResp.ok && !netResp.redirected) {
      await staticCache.put(request, netResp.clone());
      await staticCache.put('./index.html', netResp.clone());
    }
    return netResp;
  } catch (_) {
    const exactMatch = await staticCache.match(request);
    if (exactMatch) return exactMatch;
    const indexMatch = await staticCache.match('./index.html');
    if (indexMatch) return indexMatch;
    const rootMatch = await staticCache.match('./');
    if (rootMatch) return rootMatch;
    return new Response(
      '<!DOCTYPE html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Offline</title></head><body style="background:#020617;color:#e2e8f0;font-family:sans-serif;padding:24px;"><h1>Sedang Offline</h1><p>Buka aplikasi sekali saat terhubung internet untuk menyimpan berkas inti ke perangkat.</p></body></html>',
      { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
    );
  }
}

async function handleCacheFirst(request, cacheName, allowOpaque) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;

  const netResp = await fetch(request);
  const canCache = netResp && (netResp.ok || (allowOpaque && netResp.type === 'opaque'));
  if (canCache) {
    if (allowOpaque || (netResp.ok && netResp.type !== 'opaque')) {
      await cache.put(request, netResp.clone());
    }
  }
  return netResp;
}

async function handleStaleWhileRevalidate(request, cacheName, allowOpaque) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);

  const networkPromise = fetch(request)
    .then((netResp) => {
      const canCache = netResp && (netResp.ok || (allowOpaque && netResp.type === 'opaque'));
      if (canCache && !netResp.redirected) {
        cache.put(request, netResp.clone());
      }
      return netResp;
    })
    .catch(() => null);

  if (cached) return cached;
  const fresh = await networkPromise;
  if (fresh) return fresh;
  return new Response('', { status: 504, statusText: 'Offline' });
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = request.url;
  if (!url.startsWith('http://') && !url.startsWith('https://')) return;

  if (request.mode === 'navigate') {
    event.respondWith(handleNavigationRequest(request));
    return;
  }

  const parsedUrl = new URL(url);
  if (parsedUrl.origin === self.location.origin) {
    event.respondWith(handleStaleWhileRevalidate(request, STATIC_CACHE, false));
    return;
  }

  if (isPinnedScriptUrl(url)) {
    event.respondWith(handleCacheFirst(request, STATIC_CACHE, true));
    return;
  }

  if (isGeoDataUrl(url)) {
    event.respondWith(handleCacheFirst(request, DATA_CACHE, false));
    return;
  }

  if (isFontCssUrl(url)) {
    event.respondWith(handleStaleWhileRevalidate(request, FONT_CACHE, true));
    return;
  }

  if (isFontFileUrl(url)) {
    event.respondWith(handleCacheFirst(request, FONT_CACHE, true));
  }
});
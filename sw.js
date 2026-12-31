// مسابقة service worker: the app opens without a connection and the last screens
// stay available. Sending an answer still needs the network.
const VERSION = 'musabaqa-v8';
const SHELL = 'musabaqa-shell-' + VERSION;
const DATA = 'musabaqa-data-' + VERSION;
const SHELL_FILES = ['/', '/index.html', '/styles.css', '/app.js', '/manifest.webmanifest',
  '/offline.html', '/icons/icon-192.png', '/icons/icon-512.png',
  '/icons/icon-maskable-512.png', '/icons/apple-touch-icon.png',
  '/sfx/correct.mp3', '/sfx/wrong.mp3', '/sfx/result-good.mp3', '/sfx/result-mid.mp3'];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    await Promise.all(SHELL_FILES.map(async (url) => {
      try { await cache.add(new Request(url, { cache: 'reload' })); } catch (e) {}
    }));
    self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keep = new Set([SHELL, DATA]);
    const names = await caches.keys();
    await Promise.all(names.filter((n) => !keep.has(n)).map((n) => caches.delete(n)));
    await self.clients.claim();
  })());
});

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res && res.ok) cache.put(request, res.clone()).catch(() => {});
  return res;
}

async function networkFirst(request, cacheName, fallback) {
  const cache = await caches.open(cacheName);
  try {
    const res = await fetch(request);
    if (res && res.ok) cache.put(request, res.clone()).catch(() => {});
    return res;
  } catch (e) {
    const hit = await cache.match(request);
    if (hit) return hit;
    if (fallback) {
      const shell = await caches.open(SHELL);
      const page = await shell.match(fallback);
      if (page) return page;
    }
    throw e;
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.startsWith('/api/')) {
    event.respondWith(networkFirst(req, DATA).catch(() => new Response(
      JSON.stringify({ offline: true, error: 'مفيش نت' }),
      { status: 503, headers: { 'Content-Type': 'application/json; charset=utf-8' } })));
    return;
  }
  if (req.mode === 'navigate') {
    event.respondWith(networkFirst(req, SHELL, '/index.html').catch(async () => {
      const shell = await caches.open(SHELL);
      return (await shell.match('/offline.html')) || new Response('offline', { status: 503 });
    }));
    return;
  }
  // ملفات الكود بتتجاب من الشبكة الأول، عشان أي نشر جديد يبان من أول فتحة،
  // والكاش بيبقى احتياطي وقت مفيش نت بس.
  if (/\/(app\.js|styles\.css|index\.html|admin\.html|download\.html)$/.test(url.pathname)) {
    event.respondWith(networkFirst(req, SHELL).catch(() => new Response('', { status: 504 })));
    return;
  }
  event.respondWith(cacheFirst(req, SHELL).catch(() => new Response('', { status: 504 })));
});

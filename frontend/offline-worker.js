// Vite prepends the build version and exact public asset integrity map.
const cacheName = 'scriptkata-startup-' + version;
const types = { html: 'text/html', css: 'text/css', js: 'javascript', svg: 'image/svg+xml' };

async function prepare(repair = false) {
  const cache = await caches.open(cacheName);
  for (const [path, integrity] of Object.entries(assets)) {
    if (repair && await cache.match(path)) continue;
    const response = await fetch(path, {
      signal: AbortSignal.timeout(20000), credentials: 'omit', redirect: 'error', cache: 'no-store', integrity,
    });
    const type = response.headers.get('Content-Type')?.split(';')[0];
    const expected = types[path.split('.').pop()];
    if (response.status !== 200 || response.type !== 'basic' || response.redirected ||
        !(expected === 'javascript' ? /^(text|application)\/javascript$/.test(type) : type === expected)) {
      throw new Error('Invalid startup asset');
    }
    await cache.put(path, response);
  }
}

self.addEventListener('install', event => {
  event.waitUntil(prepare().catch(async error => {
    await caches.delete(cacheName);
    throw error;
  }));
});

// Normal activation waits for old controlled tabs to close.
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys
    .filter(key => /^scriptkata-startup-[a-f0-9]{64}$/.test(key) && key !== cacheName)
    .map(key => caches.delete(key)))));
});

self.addEventListener('message', event => {
  if (!event.ports[0] || !['check', 'repair'].includes(event.data)) return;
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    if (event.data === 'repair') await prepare(true);
    const keys = new Set((await cache.keys()).map(key => key.url));
    return Object.keys(assets).every(path => keys.has(self.location.origin + path));
  })().catch(() => false).then(ok => event.ports[0].postMessage(ok)));
});

async function navigate(request) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2000);
  try {
    // Preserve redirects, denials and HTTP failures. Never store this response.
    const response = await fetch(request, { signal: controller.signal });
    // The server can stall after flushing headers for the small entry page.
    if (response.status === 200 && response.headers.get('Content-Type')?.startsWith('text/html')) {
      await response.clone().arrayBuffer();
    }
    return response;
  } catch (error) {
    const shell = await caches.match('/index.html', { cacheName });
    if (!shell) throw error;
    return shell;
  } finally {
    clearTimeout(timer);
  }
}

self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (request.mode === 'navigate') {
    if (/^\/(?:(cell|codex|books|map|library|plans)\/?)?$/.test(url.pathname)) {
      event.respondWith(navigate(request));
    }
  } else if (!url.search && url.pathname !== '/index.html' && Object.hasOwn(assets, url.pathname)) {
    event.respondWith(caches.match(request, { cacheName }).catch(() => null)
      .then(hit => hit || fetch(request)));
  }
});

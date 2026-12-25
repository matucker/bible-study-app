// Temporary update for browsers that installed the former startup worker.
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    try {
      const keys = await caches.keys();
      await Promise.all(keys.filter(key => /^scriptkata-startup-[a-f0-9]{64}$/.test(key))
        .map(key => caches.delete(key)));
    } finally {
      await self.registration.unregister();
    }
  })());
});

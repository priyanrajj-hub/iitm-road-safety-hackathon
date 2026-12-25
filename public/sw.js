const CACHE_NAME = 'crashbeacon-v2';
const ASSETS = [
  '/',
  '/index.html',
  '/styles.css',
  '/app.js',
  '/icon.svg',
  '/manifest.webmanifest',
  '/engine/geo.js',
  '/engine/i18n.js',
  '/engine/breakerWarning.js',
  '/engine/crashDetector.js',
  '/engine/sosDispatcher.js',
  '/engine/fixListAggregator.js',
  '/engine/scenarios.js',
  '/engine/mlInference.js',
  '/engine/mlModel.json',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.url.includes('/api/') || event.request.url.includes('/media/')) return;
  event.respondWith(caches.match(event.request).then((cached) => cached || fetch(event.request)));
});

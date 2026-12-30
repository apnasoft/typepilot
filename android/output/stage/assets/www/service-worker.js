const CACHE_NAME = 'typepilot-shell-v2';
const APP_SHELL = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/css/app.dd77add3.css',
  '/css/typepilot-custom607e.css?v=lesson-manager-v6',
  '/js/app.25b77aab176d.js?v=typepilot-backspace-highlight-v16',
  '/js/typepilot-lessons607e.js?v=lesson-manager-v6',
  '/fonts/RussoOne-Regular.ttf',
  '/fonts/element-icons.535877f5.woff',
  '/fonts/element-icons.732389de.ttf',
  '/fonts/ionicons.143146fa.woff2',
  '/fonts/ionicons.99ac3308.woff',
  '/fonts/ionicons.d535a25a.ttf',
  '/fonts/MaterialIcons-Regular.0509ab09.woff2',
  '/fonts/MaterialIcons-Regular.29b882f0.woff',
  '/fonts/MaterialIcons-Regular.96c47680.eot',
  '/fonts/MaterialIcons-Regular.d120c85b.ttf',
  '/fonts/Kruti_Dev_010.377392a4.ttf',
  '/fonts/Bamini.fafe81ca.TTF',
  '/fonts/BHARATHI.e75d38c2.TTF',
  '/fonts/asees.d81a6f61.ttf',
  '/img/typepilot-logo.svg',
  '/img/typepilot-icon-192.png',
  '/img/typepilot-icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(
      keys.filter((key) => key.startsWith('typepilot-shell-') && key !== CACHE_NAME)
        .map((key) => caches.delete(key))
    )).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  // Only cache-first same-origin static files. API calls always hit the local server.
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put('/index.html', copy));
          return response;
        })
        .catch(() => caches.match('/index.html'))
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request)
        .then((response) => {
          if (response && response.ok && response.type === 'basic') {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => caches.match(request, { ignoreSearch: true }));
    })
  );
});

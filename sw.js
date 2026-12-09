/* sw.js - service worker: makes the app work offline.
   Network first (so updates arrive when online), cached copy when offline. */
const CACHE = 'swd-billing-v99';
const FILES = [
  './', 'index.html', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png',
  'js/cloud-config.js', 'js/cloud.js',
  'css/style.css',
  'js/storage.js', 'js/billing.js', 'js/printer.js', 'js/csv.js', 'js/datepicker.js', 'js/views.js', 'js/admin.js', 'js/app.js'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    fetch(e.request)
      .then(res => { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); return res; })
      .catch(() => caches.match(e.request).then(res => res || caches.match('index.html')))
  );
});

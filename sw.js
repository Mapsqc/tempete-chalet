// Service worker : garde l'appli et le jeu en cache pour qu'ils marchent
// au chalet même sans réseau, une fois ouverts une première fois.
const CACHE = 'tempete-v14';
const FILES = [
  './',
  'index.html',
  'app.js',
  'scene.js',
  'styles.css',
  'data.json',
  'manifest.webmanifest',
  'icon-180.png',
  'icon-192.png',
  'icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// Réseau d'abord (pour recevoir les corrections des game masters),
// puis le cache si le réseau ne répond pas. « no-cache » force le navigateur
// à revalider auprès du serveur au lieu de servir une vieille copie HTTP.
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  event.respondWith(
    fetch(event.request, { cache: 'no-cache' })
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(event.request, copy));
        }
        return response;
      })
      .catch(() => caches.match(event.request, { ignoreSearch: true })
        .then((cached) => cached ?? caches.match('index.html'))),
  );
});

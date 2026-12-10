/**
 * Service Worker for Tomato Novel Downloader
 * Provides offline support and push notifications
 */

const CACHE_NAME = 'tomato-novel-dl-v1';
const STATIC_ASSETS = [
  '/',
  '/index.html',
];

// Install - cache static assets
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS))
  );
  self.skipWaiting();
});

// Activate - clean old caches
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
    )
  );
  self.clients.claim();
});

// Fetch - network first, fallback to cache
self.addEventListener('fetch', (event) => {
  // Skip non-GET requests
  if (event.request.method !== 'GET') return;

  // Skip Netlify functions (API calls)
  if (event.request.url.includes('/.netlify/functions/')) return;

  event.respondWith(
    fetch(event.request)
      .then((response) => {
        // Cache successful responses
        if (response.ok) {
          const responseClone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, responseClone));
        }
        return response;
      })
      .catch(() => caches.match(event.request))
  );
});

// Push notification handling
self.addEventListener('push', (event) => {
  if (!event.data) return;

  const data = event.data.json();
  const options = {
    body: data.body || 'Your novel is ready!',
    icon: '/icon-192.png',
    badge: '/badge-72.png',
    vibrate: [200, 100, 200],
    tag: 'novel-complete',
    requireInteraction: true,
    actions: [
      { action: 'download', title: 'Download' },
      { action: 'dismiss', title: 'Dismiss' },
    ],
    data: { url: data.url || '/' },
  };

  event.waitUntil(self.registration.showNotification(data.title || 'Tomato Novel Downloader', options));
});

// Notification click
self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  if (event.action === 'download' && event.notification.data?.url) {
    event.waitUntil(clients.openWindow(event.notification.data.url));
  } else if (event.action !== 'dismiss') {
    event.waitUntil(clients.openWindow('/'));
  }
});

// Background sync (for offline form submissions)
self.addEventListener('sync', (event) => {
  if (event.tag === 'sync-novel-request') {
    event.waitUntil(syncNovelRequests());
  }
});

async function syncNovelRequests() {
  // Implementation for offline queue would go here
  console.log('Background sync triggered');
}
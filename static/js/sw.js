/* ═══════════════════════════════════════════════
   Service Worker — StudyFlow
   Handles push notifications even when tab is
   closed / app is not open.
   ═══════════════════════════════════════════════ */

const CACHE_NAME = 'studyflow-v1';

self.addEventListener('install', e => {
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(clients.claim());
});

/* Listen for messages from main thread */
self.addEventListener('message', e => {
  if (e.data && e.data.type === 'NOTIFY') {
    const { title, body } = e.data;
    self.registration.showNotification(title || 'Task Reminder', {
      body   : body || 'New reminder received',
      icon   : "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><text y='.9em' font-size='90'>📚</text></svg>",
      badge  : "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><text y='.9em' font-size='90'>🔔</text></svg>",
      tag    : 'sp-msg',
      renotify: true,
      vibrate: [100, 50, 100],
    });
  }
});

/* Notification click → focus / open tab */
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
      for (const client of list) {
        if (client.url.includes(self.location.origin)) {
          return client.focus();
        }
      }
      return clients.openWindow('/');
    })
  );
});

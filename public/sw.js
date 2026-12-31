const cacheName = 'open-chat-shell-v2';
const shell = ['/', '/style.css', '/app.js', '/http.js', '/icons.js', '/format.js', '/icon.svg', '/manifest.webmanifest'];
self.addEventListener('install',event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(shell)));
});
self.addEventListener('activate',event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('open-chat-shell-') && key !== cacheName).map(key => caches.delete(key)))));
});
self.addEventListener('fetch',event => {
  const url = new URL(event.request.url);
  if (url.origin !== location.origin || event.request.method !== 'GET' || !shell.includes(url.pathname) || url.search) return;
  event.respondWith(fetch(event.request).catch(async () => (await caches.match(event.request)) ?? Response.error()));
});

self.addEventListener('push',event => {
  event.waitUntil(self.registration.showNotification('Open Chat',{
    body:'New activity',
    icon:'/icon.svg',
    tag:'open-chat-activity'
  }));
});
self.addEventListener('notificationclick',event => {
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type:'window',includeUncontrolled:true });
    const window = windows.find(client => new URL(client.url).pathname === '/');
    if (window) await window.focus();
    else await self.clients.openWindow('/');
  })());
});

const cacheName = 'open-chat-shell-v1';
const shell = ['/', '/style.css', '/app.js', '/http.js', '/icons.js', '/icon.svg', '/manifest.webmanifest'];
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

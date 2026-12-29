const CACHE = "hanix-portal-shell-v0.3.25";
const SHELL = ["/", "/main.js?v=0.3.25", "/theme.css?v=0.3.25", "/assets/pwa/manifest.webmanifest", "/assets/pwa/icon-192.png", "/assets/pwa/icon-512.png", "/assets/pwa/maskable-192.png", "/assets/pwa/maskable-512.png", "/assets/pwa/apple-touch-icon.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((key) => key.startsWith("hanix-portal-shell-") && key !== CACHE).map((key) => caches.delete(key)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/") || url.pathname.startsWith("/api")) return;
  if (!SHELL.some((asset) => new URL(asset, self.location.origin).pathname === url.pathname)) return;
  event.respondWith(caches.match(request, { ignoreSearch: true }).then((cached) => cached || fetch(request)));
});

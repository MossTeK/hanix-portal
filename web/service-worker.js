const CACHE = "hanix-portal-shell-v0.3.64";
const SHELL = ["/", "/main.js?v=0.3.64", "/theme.css?v=0.3.64", "/assets/pwa/manifest.webmanifest", "/assets/pwa/icon-192.png", "/assets/pwa/icon-512.png", "/assets/pwa/maskable-192.png", "/assets/pwa/maskable-512.png", "/assets/pwa/apple-touch-icon.png"];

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
  if (url.pathname === "/" || url.pathname === "/assets/pwa/manifest.webmanifest") {
    event.respondWith(fetch(request).then(async (response) => {
      if (response.ok) await (await caches.open(CACHE)).put(request, response.clone());
      return response;
    }).catch(async () => await caches.match(request, { ignoreSearch: true }) || Response.error()));
    return;
  }
  event.respondWith(caches.match(request, { ignoreSearch: true }).then((cached) => cached || fetch(request)));
});

self.addEventListener("push", (event) => {
  event.waitUntil(self.registration.showNotification("HaNix Portal", {
    body: "A service status changed. Open HaNix Portal to review current authorized notices.",
    icon: "/assets/pwa/icon-192.png",
    badge: "/assets/pwa/maskable-192.png",
    tag: "hanix-service-status",
    renotify: true,
    data: { url: "/" },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL("/", self.location.origin).href;
  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
    const existing = clients.find((client) => new URL(client.url).origin === self.location.origin);
    return existing ? existing.focus() : self.clients.openWindow(target);
  }));
});

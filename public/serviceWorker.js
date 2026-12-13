// Retire the old shared attachment transport without reading or deleting legacy files.
self.addEventListener("install", event => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", event => {
  if (new URL(event.request.url).pathname.startsWith("/api/cache/")) {
    event.respondWith(new Response(null, { status: 410 }));
  }
});

const PREFIX = "/__remote_pkg__/";
const CACHE_NAME = "harness:remote-package:v1";

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (!url.pathname.startsWith(PREFIX)) return;
  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const hit = await cache.match(url.pathname);
      return hit ?? new Response("Not Found", { status: 404 });
    }),
  );
});

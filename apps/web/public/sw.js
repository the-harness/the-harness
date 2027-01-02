const REMOTE_PKG_PREFIX = "/__remote_pkg__/";
const REMOTE_PKG_CACHE = "harness:remote-package:v1";

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (!url.pathname.startsWith(REMOTE_PKG_PREFIX)) return;
  event.respondWith(
    caches.open(REMOTE_PKG_CACHE).then(async (cache) => {
      const hit = await cache.match(url.pathname);
      return hit ?? new Response("Not Found", { status: 404 });
    }),
  );
});

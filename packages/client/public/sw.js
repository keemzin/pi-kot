// Minimal network-only service worker for pi-kot PWA installability.
// Intentionally does NOT cache HTML, JS, CSS, API responses, or SSE streams,
// so UI updates always appear immediately with zero manual cache management.
self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  // Never intercept non-GET, API calls, or streaming requests.
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.pathname.startsWith("/api/")) return;
  // Pass straight through to the network.
  event.respondWith(fetch(req));
});

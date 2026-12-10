const CACHE_VERSION = "v9";
const CACHE_NAME = `bingri-${CACHE_VERSION}`;
const LEGACY_PREFIXES = ["pme-manager-", "bingri-"];

const APP_SHELL = [
  "./",
  "./index.html",
  "./css/style.css",
  "./js/supabase-config.js",
  "./js/supabase-api.js",
  "./js/supabase-data.js",
  "./js/app.js",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/maskable-512.png"
];

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(
      keys.filter(key =>
        LEGACY_PREFIXES.some(prefix => key.startsWith(prefix)) && key !== CACHE_NAME
      ).map(key => caches.delete(key))
    )).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).then(async response => {
        if (response.ok) {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(request, response.clone());
        }
        return response;
      }).catch(async () => {
        return (await caches.match(request)) || (await caches.match("./index.html")) || Response.error();
      })
    );
    return;
  }

  event.respondWith(
    caches.match(request).then(cached => {
      if (cached) return cached;
      return fetch(request).then(async response => {
        if (response.ok) {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(request, response.clone());
        }
        return response;
      });
    }).catch(() => new Response("Ressource indisponible hors ligne.", {
      status: 504,
      statusText: "Gateway Timeout"
    }))
  );
});

/** Service worker for ChronoNote Web App PWA.
 *
 * Implements an offline-capable, instant-launch caching strategy:
 * - Pre-caches the whole application on install (HTML, scripts, styles, icons, manifest).
 * - Serves immutable hashed static assets (/assets/) Cache-First for instant 0ms load.
 * - Serves navigation requests (index.html) with a fast network timeout (1.5s),
 *   falling back immediately to the cached shell when offline or on poor connections.
 * - Completely bypasses caching for Microsoft OAuth, Entra ID, and Graph API endpoints.
 */

// Tied to the app version (substituted at build time by vite.webapp.config.ts's
// `injectVersionPlaceholders` plugin) so every release — not just ones that
// happen to touch sw.js's own logic — gets a genuinely new cache generation. A
// hand-maintained "v2"-style literal here silently stopped protecting anything
// the moment nobody remembered to bump it: the v0.12.5 icon redesign shipped
// with this cache name unchanged, so `activate`'s cleanup below never saw a
// name mismatch, never deleted the old cache, and the precached icons stayed
// stale indefinitely — the exact bug this scheme now prevents by construction.
const CACHE_NAME = "chrononote-webapp-shell-0.41.0";

// The icon URLs carry the same `?v=` placeholder as index.html's own
// `<link>` hrefs and manifest.webmanifest's `icons[].src` (same plugin,
// same substitution) — precaching under the *exact* URL the page actually
// requests, versioned query string included, so a fetch for the current
// version always hits this cache directly instead of falling through to the
// slower stale-while-revalidate path further down.
const PRECACHE_URLS = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./icons/icon-256.png?v=0.41.0",
  "./icons/icon-512.png?v=0.41.0",
  "./icons/icon-256-maskable.png?v=0.41.0",
  "./icons/icon-512-maskable.png?v=0.41.0",
];

// Every script and style of this build, filled in by vite.webapp.config.ts. Without them the first launch after an
// update had a new page but no scripts when there was no network (§547): `activate` had just deleted the old cache.
const PRECACHE_ASSETS = ["./assets/THIRD-PARTY-NOTICES-xrhx70Hi.js", "./assets/dist-js-CKZmQmdJ.js", "./assets/index-BE7kbe7q.js", "./assets/index-DqV_yVrB.css"];

self.addEventListener("install", (event) => {
  // One file that can't be stored fails the whole install: the previous version, with its complete cache, then stays
  // in charge and the browser tries again later. Only a complete new version may replace it.
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        // `cache: "reload"` bypasses the browser's own HTTP cache for these
        // fetches — without it, a long-lived Cache-Control on the static
        // host could hand back stale bytes even into a brand-new Cache
        // Storage bucket, defeating the versioned CACHE_NAME above.
        Promise.all(
          [...PRECACHE_URLS, ...PRECACHE_ASSETS].map(async (url) => {
            const res = await fetch(url, { cache: "reload" });
            if (!res.ok) throw new Error(`precache ${url}: ${res.status}`);
            await cache.put(url, res);
          }),
        ),
      )
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);

  // Bypass service worker for Microsoft OAuth, Graph API, and cross-origin requests
  if (
    url.hostname === "login.microsoftonline.com" ||
    url.hostname === "graph.microsoft.com" ||
    url.hostname.endsWith(".microsoft.com") ||
    url.hostname.endsWith(".microsoftonline.com") ||
    url.hostname.endsWith(".microsoftpersonalcontent.com") ||
    url.hostname.endsWith(".sharepoint.com") ||
    url.hostname.endsWith(".live.com") ||
    url.origin !== self.location.origin
  ) {
    return;
  }

  if (event.request.method !== "GET") return;

  // Navigation requests (HTML page): network with fast timeout, fallback to cached shell
  if (event.request.mode === "navigate") {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        try {
          const networkPromise = fetch(event.request);
          const timeoutPromise = new Promise((_, reject) =>
            setTimeout(() => reject(new Error("Network timeout")), 1500),
          );
          const response = await Promise.race([networkPromise, timeoutPromise]);
          // Not stored: right after a deploy this is the next version's page, whose scripts this cache lacks (§547).
          // The page stored at install belongs to the scripts stored with it.
          if (response.ok) return response;
        } catch {
          // Offline or slow network — immediately fall back to cached shell
        }
        const cached =
          (await cache.match(event.request)) ||
          (await cache.match("./")) ||
          (await cache.match("./index.html")) ||
          (await cache.match("index.html"));
        if (cached) return cached;
        return fetch(event.request);
      })(),
    );
    return;
  }

  // Immutable hashed assets (/assets/): Cache-First for instant launch
  if (url.pathname.includes("/assets/")) {
    event.respondWith(
      caches.match(event.request).then((cached) => {
        if (cached) return cached;
        return fetch(event.request).then((response) => {
          if (response.ok) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          }
          return response;
        });
      }),
    );
    return;
  }

  // All other same-origin GET requests (icons, manifest, etc.): Stale-while-revalidate
  event.respondWith(
    caches.match(event.request).then((cached) => {
      const fetchPromise = fetch(event.request)
        .then((response) => {
          if (response.ok) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          }
          return response;
        })
        .catch(() => null);

      return cached || fetchPromise;
    }),
  );
});

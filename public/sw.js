/*
 * Cleanup service worker. KEEP THIS FILE AT /sw.js.
 *
 * The retired A2A.FUN game registered a caching service worker at this path.
 * Browsers that still have it will fetch this version, which deletes the game's
 * caches, unregisters itself and reloads open tabs. Deleting this file (404) or
 * rewriting /sw.js to HTML would leave the old worker, and its stale assets,
 * installed in returning visitors' browsers.
 */
self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith("a2a-static-")).map((k) => caches.delete(k)));
      await self.registration.unregister();
      const tabs = await self.clients.matchAll({ type: "window" });
      await Promise.all(tabs.map((tab) => tab.navigate(tab.url).catch(() => {})));
    })(),
  );
});

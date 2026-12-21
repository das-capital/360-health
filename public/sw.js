// Service worker:
//  1. shows reminders that arrive by Web Push, even when the app is closed,
//     and opens the right screen when one is tapped;
//  2. keeps a copy of the app on the phone so it opens without signal (the
//     gym). Only the app itself is kept: pages and their code files. Your data
//     is never cached here; Exercises keeps its own copy (see lib/exercises/offline).

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

/* ------------------------------------------------------------ offline copy */

const CACHE = "app-v1";
// Switched off while developing (registered as /sw.js?cache=off).
const CACHING = new URL(self.location.href).searchParams.get("cache") !== "off";
// Kept in full (page and code), so these open from the phone without waiting.
const KEPT_PAGES = ["/", "/exercises"];
// For other pages: how long to wait for the network before using a copy.
const PAGE_TIMEOUT_MS = 3000;
// Code files are named after their content, so old ones pile up after updates.
const MAX_ENTRIES = 400;

self.addEventListener("fetch", (event) => {
  if (!CACHING) return;
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  // Only the app's own files. Supabase, Gemini and the app's /api are never touched.
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;

  if (request.mode === "navigate") {
    event.respondWith(KEPT_PAGES.includes(url.pathname) ? keptPage(event) : page(request));
  } else if (url.pathname.startsWith("/_next/static/") || /\.(png|svg|ico|webmanifest)$/.test(url.pathname)) {
    event.respondWith(codeFile(request));
  } else if (request.headers.get("RSC") === "1") {
    // Data for moving between screens. On a weak signal, give up quickly:
    // Next.js then does a full page load instead, which is served from the copy.
    event.respondWith(
      Promise.race([
        fetch(request),
        new Promise((resolve) => setTimeout(() => resolve(Response.error()), PAGE_TIMEOUT_MS)),
      ]).catch(() => Response.error()),
    );
  }
});

// Kept pages: open the copy at once and fetch a newer one for next time.
async function keptPage(event) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(pathKey(event.request.url));
  if (!hit) return page(event.request);
  if (!onMobileData()) event.waitUntil(keep(cache, pathKey(event.request.url)).catch(() => {}));
  return hit;
}

// A weak mobile signal is left alone while the app has a working copy.
const onMobileData = () => self.navigator.connection?.type === "cellular";

// Other pages: use the network if it answers quickly, else the copy on the phone.
async function page(request) {
  const cache = await caches.open(CACHE);
  const network = fetch(request).then(async (response) => {
    // A redirect means signed out (sent to /login): don't keep that.
    // Kept pages are only ever stored together with their code (see keep).
    if (response.ok && !response.redirected && !KEPT_PAGES.includes(new URL(request.url).pathname)) {
      await cache.put(pathKey(request.url), response.clone());
    }
    return response;
  });
  network.catch(() => {}); // if the copy is used, a later network failure is fine
  const saved = () => cache.match(pathKey(request.url)).then((hit) => hit || cache.match("/"));

  try {
    const response = await Promise.race([
      network,
      new Promise((_, reject) => setTimeout(() => reject(new Error("slow")), PAGE_TIMEOUT_MS)),
    ]);
    return response;
  } catch {
    const hit = await saved();
    if (hit) return hit;
    return network; // nothing saved: keep waiting for the network after all
  }
}

// Code files never change once published, so the copy on the phone is always right.
async function codeFile(request) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;
  const response = await fetch(request);
  if (response.ok) await cache.put(request, response.clone());
  return response;
}

// Pages are kept by path only, so /exercises?t=push uses the /exercises copy.
function pathKey(href) {
  const url = new URL(href);
  return url.origin + url.pathname;
}

// Sent by the app on every start (while online): fetch the main pages and all
// the code files they use, so the app can open offline even on screens not yet visited.
self.addEventListener("message", (event) => {
  if (!CACHING || event.data?.type !== "warm") return;
  event.waitUntil(warm(event.data.pages || []));
});

async function warm(pages) {
  const cache = await caches.open(CACHE);
  for (const path of pages) {
    try {
      const key = pathKey(new URL(path, self.location.origin).href);
      if (onMobileData() && (await cache.match(key))) continue;
      await keep(cache, key);
    } catch {
      // Offline or failed: try again next time the app starts.
    }
  }
  await trim(cache);
}

const codeFiles = (html) => new Set(html.match(/\/_next\/static\/[^"'\s)\\]+/g) || []);

// Store a page, but only once all its code files are stored too. If the signal
// drops halfway, the older copy stays, which still works as a whole.
async function keep(cache, key) {
  const response = await fetch(key, { credentials: "same-origin" });
  if (!response.ok || response.redirected) return; // redirected = signed out
  const html = await response.clone().text();
  for (const file of codeFiles(html)) {
    if (await cache.match(file)) continue;
    const asset = await fetch(file);
    if (!asset.ok) throw new Error("missing file");
    await cache.put(file, asset);
  }
  await cache.put(key, response);
}

// Drop the oldest entries, but never a kept page or the code it needs.
async function trim(cache) {
  const keys = await cache.keys();
  let extra = keys.length - MAX_ENTRIES;
  if (extra <= 0) return;
  const needed = new Set();
  for (const path of KEPT_PAGES) {
    const hit = await cache.match(path);
    if (!hit) continue;
    needed.add(path);
    for (const file of codeFiles(await hit.text())) needed.add(file);
  }
  for (const request of keys) {
    if (extra <= 0) break;
    const url = new URL(request.url);
    if (needed.has(url.pathname) || needed.has(url.pathname + url.search)) continue;
    await cache.delete(request);
    extra--;
  }
}

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : "" };
  }
  const title = data.title || "360 Health";
  const tag = data.tag || "reminder";
  const options = {
    body: data.body || "",
    // Same tag = a newer reminder of the same kind replaces the older one.
    tag,
    icon: "/icon-192.png",
    data: { url: data.url || "/", title, tag },
  };
  // Yesterday's mobility can be answered straight from the notification.
  if (data.mobility && data.mobility.date) {
    options.data.mobility = data.mobility;
    options.actions = [
      { action: "mobility-yes", title: "Mobility: Yes" },
      { action: "mobility-no", title: "Mobility: No" },
    ];
  }
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data || {};

  if ((event.action === "mobility-yes" || event.action === "mobility-no") && data.mobility) {
    event.waitUntil(answerMobility(data, event.action === "mobility-yes"));
    return;
  }

  event.waitUntil(openApp(data.url || "/"));
});

// Save the mobility answer without opening the app. If that fails (for
// example, logged out), open the Mobility screen instead.
async function answerMobility(data, done) {
  let saved = false;
  try {
    const response = await fetch("/api/mobility", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ date: data.mobility.date, done }),
    });
    saved = response.ok && (await response.json()).saved === true;
  } catch {
    saved = false;
  }
  if (!saved) {
    await openApp("/mobility");
    return;
  }
  // Anything else still to log? Show the reminder again without the mobility part.
  if (data.mobility.rest) {
    await self.registration.showNotification(data.title || "360 Health", {
      body: data.mobility.rest,
      tag: data.tag || "reminder",
      icon: "/icon-192.png",
      data: { url: data.url || "/", title: data.title, tag: data.tag },
    });
  }
}

async function openApp(path) {
  const target = new URL(path, self.location.origin).href;
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const open = windows.find((client) => new URL(client.url).origin === self.location.origin);

  if (open) {
    try {
      // Bring the app forward FIRST. The phone only allows this for a brief
      // moment after the tap, so nothing slow may come before it.
      const focused = await open.focus();
      // Then move it to the right screen, without letting a stuck page hold things up.
      const client = focused || open;
      if ("navigate" in client) {
        await Promise.race([
          client.navigate(target).catch(() => {}),
          new Promise((resolve) => setTimeout(resolve, 2000)),
        ]);
      }
      return;
    } catch {
      // Could not bring that window forward; open a fresh one instead.
    }
  }
  await self.clients.openWindow(target);
}

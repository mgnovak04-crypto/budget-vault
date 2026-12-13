// Budget Vault's service worker: lets the app open without a connection.
//
// It only serves the app's own files (the page, scripts, styles and icons) from the
// cache that the page fills (js/offline.js). Budget data never passes through here:
// it stays in the encrypted copy on this device (js/device.js), and requests to the
// server are left alone. This file never writes to a cache.

const PREFIX = 'budget-vault-';
const SCOPE = new URL('./', self.location.href);
const APP_FILE = /\.(?:js|css|svg|png|webmanifest)$/;
const PAGE_WAIT = 4_000; // on a weak connection, open the saved copy after this long

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== SCOPE.origin || !url.pathname.startsWith(SCOPE.pathname)) return;
  const path = url.pathname.slice(SCOPE.pathname.length);
  if (path === 'sw.js' || path.startsWith('tests/') || path.startsWith('app/')) return;
  if (request.mode === 'navigate') {
    if (path === '' || path === 'index.html') event.respondWith(page(request));
    return;
  }
  if (!APP_FILE.test(path)) return; // e.g. the server's API
  // Versioned files (?v=...) never change, so the saved copy is used first.
  event.respondWith(url.searchParams.has('v') ? savedFirst(request) : networkFirst(request));
});

// The app page: from the network when it answers, otherwise the saved copy.
async function page(request) {
  const saved = fromCache(SCOPE.href);
  const network = fetch(request);
  network.catch(() => {}); // may lose the race below; its failure is handled there
  const wait = new Promise((resolve) => { setTimeout(resolve, PAGE_WAIT); });
  try {
    return await Promise.race([network, wait.then(async () => (await saved) || network)]);
  } catch {
    return (await saved) || Response.error();
  }
}

async function savedFirst(request) {
  return (await fromCache(request)) || fetch(request);
}

async function networkFirst(request) {
  try {
    return await fetch(request);
  } catch (err) {
    const saved = await fromCache(request);
    if (saved) return saved;
    throw err;
  }
}

// Looks only in Budget Vault's own caches, newest first.
async function fromCache(key) {
  const names = (await caches.keys()).filter((name) => name.startsWith(PREFIX)).reverse();
  for (const name of names) {
    const hit = await (await caches.open(name)).match(key);
    if (hit) return hit;
  }
  return undefined;
}

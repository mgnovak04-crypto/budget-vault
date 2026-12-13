// Lets the app open without a connection: registers the service worker (../sw.js)
// and saves this version's files - the page, scripts, styles and icons - in a cache
// it can serve them from. Only the app's own files are saved here; budget data stays
// in the encrypted copy on this device (device.js).

const PREFIX = 'budget-vault-';
const SCOPE = new URL('../', import.meta.url);
// Every deployed file is requested with ?v=<version> (scripts/configure.mjs).
const VERSION = new URL(import.meta.url).searchParams.get('v') || 'dev';
const ICONS = ['icon.svg', 'manifest.webmanifest', 'apple-touch-icon.png', 'icon-192.png', 'icon-512.png'];
const APP_FILE = /\.(?:js|css|svg|png|webmanifest)$/;

/** Sets up offline use. Never throws: without it the app still works online. */
export async function enableOffline() {
  try {
    if (!globalThis.isSecureContext || !('serviceWorker' in navigator) || !globalThis.caches) return;
    await register();
    await saveAppFiles();
  } catch (err) {
    console.warn("Couldn't update the copy kept for offline use:", err?.message || err);
  }
}

async function register() {
  const url = new URL('sw.js', SCOPE).href;
  // The page only accepts script addresses made by a policy it names (see the CSP in
  // index.html); this one allows exactly the service worker's address.
  const policy = globalThis.trustedTypes?.createPolicy('budget-vault-sw', {
    createScriptURL(value) {
      if (value !== url) throw new TypeError('Unexpected service worker address.');
      return value;
    },
  });
  await navigator.serviceWorker.register(policy ? policy.createScriptURL(url) : url, { updateViaCache: 'none' });
}

async function saveAppFiles() {
  const name = PREFIX + VERSION;
  const cache = await caches.open(name);
  const page = await currentPage();
  // The page is saved last, so it marks a complete copy of this version.
  if (VERSION === 'dev' || !(await cache.match(SCOPE.href))) {
    try {
      await cache.addAll(appFiles());
    } catch (err) {
      await caches.delete(name); // never keep a partial copy
      throw err;
    }
  }
  await cache.put(SCOPE.href, page);
  for (const old of await caches.keys()) {
    if (old.startsWith(PREFIX) && old !== name) await caches.delete(old);
  }
}

// The page as published now - only if it still belongs to this version.
async function currentPage() {
  const response = await fetch(SCOPE.href, { cache: 'no-cache' });
  if (!response.ok) throw new Error(`The app page answered ${response.status}.`);
  if (VERSION !== 'dev' && !(await response.clone().text()).includes(`?v=${VERSION}`)) {
    throw new Error('A newer version was published; it is saved on the next visit.');
  }
  return response;
}

// The files this page loaded (all modules are imported up front), plus the icons.
function appFiles() {
  const urls = new Set(ICONS.map((file) => new URL(file, SCOPE).href));
  for (const entry of performance.getEntriesByType('resource')) {
    const url = new URL(entry.name);
    const path = url.pathname.slice(SCOPE.pathname.length);
    if (url.origin === SCOPE.origin && url.pathname.startsWith(SCOPE.pathname) && APP_FILE.test(path)
      && !path.startsWith('tests/') && !path.startsWith('app/') && path !== 'sw.js') {
      urls.add(url.href);
    }
  }
  return [...urls];
}

// Budget Vault's service worker: lets the app open without a connection.
//
// It only serves the app's own files (the page, scripts, styles and icons) from the
// cache that the page fills (js/offline.js). Budget data never passes through here:
// it stays in the encrypted copy on this device (js/device.js), and requests to the
// server are left alone. This file never writes to a cache.
//
// It also shows bill reminders (js/reminders.js): each arrives encrypted with this
// device's own key, which it reads from IndexedDB to open the reminder.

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

// ---------- Bill reminders ----------

const td = new TextDecoder();

function deviceKey() {
  return new Promise((resolve) => {
    const open = indexedDB.open('budget-vault-reminders', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('keys');
    open.onerror = () => resolve(null);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const req = db.transaction('keys', 'readonly').objectStore('keys').get('device');
        req.onsuccess = () => { db.close(); resolve(req.result?.key || null); };
        req.onerror = () => { db.close(); resolve(null); };
      } catch {
        db.close();
        resolve(null);
      }
    };
  });
}

function fromBase64Url(value) {
  const text = atob(value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '='));
  return Uint8Array.from(text, (c) => c.charCodeAt(0));
}

async function openReminder(payload) {
  const key = await deviceKey();
  if (!key || !payload) return null;
  const bytes = fromBase64Url(payload.trim());
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, key, bytes.slice(12));
  const message = JSON.parse(td.decode(plain));
  return typeof message?.t === 'string' ? message : null;
}

self.addEventListener('push', (event) => {
  event.waitUntil((async () => {
    let message = null;
    try {
      message = await openReminder(event.data ? event.data.text() : '');
    } catch { /* a key from before reminders were turned off and on again */ }
    // A push must always show something; without a readable reminder, say so plainly.
    const title = message ? message.t.slice(0, 120) : 'Budget Vault';
    await self.registration.showNotification(title, {
      body: message ? String(message.b || '').slice(0, 240) : 'You have a reminder. Open Budget Vault to see it.',
      tag: message?.tag ? String(message.tag).slice(0, 100) : undefined,
      icon: new URL('icon-192.png', SCOPE).href,
      badge: new URL('icon-192.png', SCOPE).href,
      data: { url: typeof message?.url === 'string' && message.url.startsWith('#/') ? message.url : '' },
    });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || '', SCOPE).href;
  event.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const client = open.find((c) => c.url.startsWith(SCOPE.href));
    if (client) {
      await client.focus();
      if ('navigate' in client) await client.navigate(target).catch(() => {});
      return;
    }
    await self.clients.openWindow(target);
  })());
});

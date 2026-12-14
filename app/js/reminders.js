// Bill reminders as notifications on your phone (or computer).
//
// Each device that turns reminders on gets a push subscription (an address at its
// browser's push service) and its own random key. The key is kept in two places: on
// the device (IndexedDB, where the service worker reads it to show a reminder) and in
// your encrypted vault, so your other devices can prepare reminders for it too.
// Reminders are worked out here, encrypted with each device's key, and stored on the
// server with the time to send them. The server only ever sees when to send
// something, never what it says.

import { upcomingPayments, payDates, addDays } from './finance.js';
import { money } from './format.js';

export const WINDOW_DAYS = 35;
export const BILL_HOUR = 18; // the evening before a bill is due
export const PAYDAY_HOUR = 8;

const te = new TextEncoder();
const td = new TextDecoder();

// ---------- What to remind about, and when ----------

function localTime(iso, hour) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d, hour, 0, 0, 0);
}

function localIso(date) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
}

/**
 * Reminders for the coming weeks: each unpaid bill and minimum debt payment the
 * evening before it's due, and each payday in the morning. Only times after `now`.
 * Each is { at: Date, title, body, tag }.
 */
export function reminderSchedule(data, now = new Date(), { days = WINDOW_DAYS } = {}) {
  const today = localIso(now);
  const out = [];
  for (const p of upcomingPayments(data, addDays(today, 1), days)) {
    if (p.paid || p.overdue) continue;
    const at = localTime(addDays(p.date, -1), BILL_HOUR);
    const what = p.kind === 'debt' ? `${p.name} payment due tomorrow` : `${p.name} due tomorrow`;
    const how = p.kind === 'debt' ? 'Minimum payment' : p.autopay ? 'Autopay' : 'Tap to mark it paid';
    out.push({ at, title: what, body: `${money(p.amount)} · ${how}.`, tag: `${p.kind}-${p.id}-${p.date}`, url: '#/transactions' });
  }
  for (const income of data.incomes) {
    for (const d of payDates(income, today, addDays(today, days + 1))) {
      out.push({ at: localTime(d, PAYDAY_HOUR), title: `Payday: ${income.name}`, body: `${money(income.amount)} should arrive today.`, tag: `pay-${income.id}-${d}`, url: '#/dashboard' });
    }
  }
  return out.filter((r) => r.at > now).sort((a, b) => a.at - b.at);
}

// ---------- Encryption with a device's key ----------

export function toBase64Url(bytes) {
  let text = '';
  for (const b of new Uint8Array(bytes)) text += String.fromCharCode(b);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(value) {
  const s = String(value);
  const text = atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '='));
  return Uint8Array.from(text, (c) => c.charCodeAt(0));
}

export function newDeviceKey() {
  return toBase64Url(globalThis.crypto.getRandomValues(new Uint8Array(32)));
}

async function aesKey(raw, usages) {
  return globalThis.crypto.subtle.importKey('raw', typeof raw === 'string' ? fromBase64Url(raw) : raw, 'AES-GCM', false, usages);
}

/** Encrypts a reminder for one device: base64url(iv | AES-GCM ciphertext). */
export async function sealReminder(keyRaw, message) {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const key = await aesKey(keyRaw, ['encrypt']);
  const sealed = new Uint8Array(await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, te.encode(JSON.stringify(message))));
  const out = new Uint8Array(12 + sealed.length);
  out.set(iv);
  out.set(sealed, 12);
  return toBase64Url(out);
}

/** The service worker does the same with the key kept on the device (see sw.js). */
export async function openReminder(key, payload) {
  const bytes = fromBase64Url(payload);
  const k = typeof key === 'string' ? await aesKey(key, ['decrypt']) : key;
  const plain = await globalThis.crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, k, bytes.slice(12));
  return JSON.parse(td.decode(plain));
}

/** Rows for the server: every reminder, sealed for every device. */
export async function reminderRows(data, devices, now = new Date()) {
  const schedule = reminderSchedule(data, now);
  const rows = [];
  for (const device of devices) {
    for (const r of schedule) {
      rows.push({
        subscription_id: device.id,
        send_at: r.at.toISOString(),
        payload: await sealReminder(device.key, { t: r.title, b: r.body, tag: r.tag, url: r.url }),
      });
    }
  }
  return { rows, fingerprint: JSON.stringify([devices.map((d) => d.id).sort(), schedule.map((r) => [r.at.getTime(), r.title, r.body])]) };
}

// ---------- This device: the key the service worker reads ----------

const DB_NAME = 'budget-vault-reminders';

function idb() {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, 1);
    open.onupgradeneeded = () => open.result.createObjectStore('keys');
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
}

async function idbDo(mode, fn) {
  const db = await idb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('keys', mode);
      const req = fn(tx.objectStore('keys'));
      tx.oncomplete = () => resolve(req?.result);
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

/** { id, key: CryptoKey } for this device, or null when reminders are off here. */
export async function thisDevice() {
  try {
    return (await idbDo('readonly', (s) => s.get('device'))) || null;
  } catch {
    return null;
  }
}

async function rememberDevice(id, keyRaw) {
  const key = await aesKey(keyRaw, ['decrypt']); // non-extractable: it can't be read back out
  await idbDo('readwrite', (s) => s.put({ id, key }, 'device'));
}

async function forgetDevice() {
  try { await idbDo('readwrite', (s) => s.delete('device')); } catch { /* nothing kept */ }
}

// ---------- Turning reminders on and off ----------

export function support() {
  const g = globalThis;
  if (!g.isSecureContext || !('serviceWorker' in g.navigator) || !('PushManager' in g) || !('Notification' in g)) {
    const iphone = /iPhone|iPad/.test(g.navigator?.userAgent || '');
    const standalone = g.matchMedia?.('(display-mode: standalone)').matches || g.navigator?.standalone === true;
    return iphone && !standalone ? 'install' : 'unsupported';
  }
  if (Notification.permission === 'denied') return 'blocked';
  return 'ok';
}

export function deviceName() {
  const ua = globalThis.navigator?.userAgent || '';
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  if (/Android/.test(ua)) return 'Android phone';
  if (/Mac/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Windows computer';
  return 'This device';
}

/**
 * Asks for permission (call this from a tap), subscribes this browser and registers
 * it. Returns the new device record for the vault: { id, key, name, added }.
 */
export async function enableHere(client) {
  if ((await Notification.requestPermission()) !== 'granted') {
    throw new Error('Notifications are turned off for Budget Vault. Allow them in your settings, then try again.');
  }
  const { publicKey } = await client.push.vapidKey();
  const registration = await Promise.race([
    navigator.serviceWorker.ready,
    new Promise((_, reject) => { setTimeout(() => reject(new Error('Budget Vault isn\'t fully installed on this device yet. Reload the page and try again.')), 10_000); }),
  ]);
  let subscription = await registration.pushManager.getSubscription();
  const wanted = toBase64Url(fromBase64Url(publicKey));
  const current = subscription?.options?.applicationServerKey ? toBase64Url(subscription.options.applicationServerKey) : null;
  if (subscription && current && current !== wanted) {
    await subscription.unsubscribe();
    subscription = null;
  }
  subscription ||= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromBase64Url(publicKey) });
  const json = subscription.toJSON();
  const id = await client.push.addDevice({ endpoint: json.endpoint, p256dh: json.keys.p256dh, auth: json.keys.auth });
  const key = newDeviceKey();
  await rememberDevice(id, key);
  return { id, key, name: deviceName(), added: new Date().toISOString().slice(0, 10) };
}

/** Turns reminders off here: stops the browser's subscription and forgets the key. */
export async function disableHere(client, id) {
  try {
    const registration = await navigator.serviceWorker.ready;
    await (await registration.pushManager.getSubscription())?.unsubscribe();
  } catch { /* already gone */ }
  await forgetDevice();
  if (id) await client.push.removeDevice(id);
}

/** Sends a "Reminders are on" message to this device right away. */
export async function sendTest(client, device) {
  const payload = await sealReminder(device.key, { t: 'Reminders are on', b: 'You\'ll hear from Budget Vault the evening before a bill is due.', tag: 'test', url: '#/settings' });
  await client.push.test(device.id, payload);
}

// ---------- Keeping the server's reminders up to date ----------

const FINGERPRINT = 'budget-vault-reminders-sent';

/**
 * Replaces the server's reminders with fresh ones for every device in the vault.
 * Skips the upload when nothing changed since this device last sent them, unless
 * `force`. Devices that no longer exist on the server are left out, and returned in
 * `missing` so the caller can drop them from the vault.
 */
export async function syncReminders(client, data, { force = false, now = new Date() } = {}) {
  const devices = data.reminderDevices || [];
  if (!devices.length) return { skipped: true, missing: [] };
  const known = new Set(await client.push.deviceIds());
  const live = devices.filter((d) => known.has(d.id));
  const missing = devices.filter((d) => !known.has(d.id)).map((d) => d.id);
  const { rows, fingerprint } = await reminderRows(data, live, now);
  const stamp = `${client.user?.id}:${fingerprint}`;
  let last = null;
  try { last = globalThis.localStorage?.getItem(FINGERPRINT); } catch { /* storage blocked */ }
  if (!force && last === stamp) return { skipped: true, missing };
  await client.push.replaceReminders(rows);
  try { globalThis.localStorage?.setItem(FINGERPRINT, stamp); } catch { /* storage blocked */ }
  return { sent: rows.length, missing };
}

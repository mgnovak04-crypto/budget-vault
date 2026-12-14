// Web Push with nothing but WebCrypto, so the same code runs in the Supabase Edge
// Function (Deno) and in the Node tests:
//   - encryptPayload: encrypts a message for one browser (RFC 8291, "aes128gcm")
//   - vapidAuthorization: proves to the browser's push service who is sending (RFC 8292)
// The message itself is already encrypted by the app with a key only the user's
// devices have, so the server can't read it either way.

const te = new TextEncoder();
const subtle = () => globalThis.crypto.subtle;

export function toBase64Url(bytes) {
  let text = '';
  for (const b of new Uint8Array(bytes)) text += String.fromCharCode(b);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(value) {
  const text = atob(String(value).replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(String(value).length / 4) * 4, '='));
  return Uint8Array.from(text, (c) => c.charCodeAt(0));
}

export function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

export async function hkdf(salt, ikm, info, length) {
  const key = await subtle().importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await subtle().deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

const RECORD_SIZE = 4096;

/**
 * Encrypts `message` (a string) for a browser's push subscription keys
 * { p256dh, auth } (base64url, as PushSubscription.toJSON() gives them).
 * `salt` and `serverKeys` are only passed in by tests.
 */
export async function encryptPayload(message, { p256dh, auth }, { salt, serverKeys } = {}) {
  const uaPublic = fromBase64Url(p256dh);
  const authSecret = fromBase64Url(auth);
  if (uaPublic.length !== 65 || authSecret.length < 16) throw new Error('Invalid push subscription keys.');
  const keys = serverKeys || await subtle().generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await subtle().exportKey('raw', keys.publicKey));
  const uaKey = await subtle().importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await subtle().deriveBits({ name: 'ECDH', public: uaKey }, keys.privateKey, 256));
  const ikm = await hkdf(authSecret, shared, concat(te.encode('WebPush: info\0'), uaPublic, asPublic), 32);
  const recordSalt = salt || globalThis.crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(recordSalt, ikm, te.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(recordSalt, ikm, te.encode('Content-Encoding: nonce\0'), 12);
  const plain = concat(te.encode(message), new Uint8Array([2])); // 2 = last (and only) record
  if (plain.length + 16 > RECORD_SIZE - 86) throw new Error('Push message too long.');
  const key = await subtle().importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const sealed = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv: nonce }, key, plain));
  const header = new Uint8Array(21);
  header.set(recordSalt, 0);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE);
  header[20] = asPublic.length;
  return concat(header, asPublic, sealed);
}

/** A new VAPID key pair: the public key (base64url, for the app) and the private key as a JWK. */
export async function generateVapidKeys() {
  const keys = await subtle().generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  return {
    publicKey: toBase64Url(await subtle().exportKey('raw', keys.publicKey)),
    privateJwk: await subtle().exportKey('jwk', keys.privateKey),
  };
}

/** The Authorization header value for sending to `endpoint`. */
export async function vapidAuthorization(endpoint, { publicKey, privateJwk }, subject, now = Date.now()) {
  const encode = (value) => toBase64Url(te.encode(JSON.stringify(value)));
  const claims = { aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject };
  const unsigned = `${encode({ typ: 'JWT', alg: 'ES256' })}.${encode(claims)}`;
  const key = await subtle().importKey('jwk', privateJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  // WebCrypto gives the raw r||s signature that ES256 JWTs use.
  const signature = await subtle().sign({ name: 'ECDSA', hash: 'SHA-256' }, key, te.encode(unsigned));
  return `vapid t=${unsigned}.${toBase64Url(signature)}, k=${publicKey}`;
}

/**
 * Sends one push message. Resolves to the push service's HTTP status: 201 (or any
 * 2xx) sent; 404 or 410 the subscription is gone for good.
 */
export async function sendPush(subscription, message, vapid, { subject, ttl = 24 * 3600, fetchFn = fetch } = {}) {
  const body = await encryptPayload(message, subscription);
  const res = await fetchFn(subscription.endpoint, {
    method: 'POST',
    headers: {
      Authorization: await vapidAuthorization(subscription.endpoint, vapid, subject),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: String(ttl),
      Urgency: 'normal',
    },
    body,
  });
  await res.body?.cancel?.();
  return res.status;
}

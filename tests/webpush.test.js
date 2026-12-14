import { test, assert } from './harness.js';
import {
  encryptPayload, vapidAuthorization, generateVapidKeys, toBase64Url, fromBase64Url, hkdf, concat,
} from '../supabase/functions/budget-vault-reminders/webpush.js';
import { handle } from '../supabase/functions/budget-vault-reminders/reminders.js';

const te = new TextEncoder();
const subtle = globalThis.crypto.subtle;

// A browser's side of RFC 8291, written out separately to check the server's.
async function browser() {
  const keys = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const auth = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const p256dh = new Uint8Array(await subtle.exportKey('raw', keys.publicKey));
  return { keys, sub: { p256dh: toBase64Url(p256dh), auth: toBase64Url(auth) }, p256dh, auth };
}

async function decrypt(b, body) {
  const salt = body.slice(0, 16);
  const rs = new DataView(body.buffer, body.byteOffset).getUint32(16);
  const idlen = body[20];
  const asPublic = body.slice(21, 21 + idlen);
  const asKey = await subtle.importKey('raw', asPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: asKey }, b.keys.privateKey, 256));
  const ikm = await hkdf(b.auth, shared, concat(te.encode('WebPush: info\0'), b.p256dh, asPublic), 32);
  const cek = await hkdf(salt, ikm, te.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, te.encode('Content-Encoding: nonce\0'), 12);
  const key = await subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
  const plain = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, body.slice(21 + idlen)));
  assert.equal(rs, 4096);
  assert.equal(plain[plain.length - 1], 2, 'last-record padding delimiter');
  return new TextDecoder().decode(plain.slice(0, -1));
}

test('web push: a browser can decrypt what the server encrypts (RFC 8291)', async () => {
  const b = await browser();
  const body = await encryptPayload('sealed-reminder-text', b.sub);
  assert.equal(await decrypt(b, body), 'sealed-reminder-text');
});

test('web push: the VAPID header is a valid ES256 token for the push service', async () => {
  const vapid = await generateVapidKeys();
  const header = await vapidAuthorization('https://web.push.apple.com/abc123', vapid, 'https://example.org/', Date.UTC(2026, 11, 14));
  const [, token, k] = header.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.equal(k, vapid.publicKey);
  const [h64, p64, s64] = token.split('.');
  const claims = JSON.parse(new TextDecoder().decode(fromBase64Url(p64)));
  assert.equal(claims.aud, 'https://web.push.apple.com');
  assert.equal(claims.sub, 'https://example.org/');
  assert.equal(claims.exp, Date.UTC(2026, 11, 14) / 1000 + 12 * 3600);
  const pub = await subtle.importKey('raw', fromBase64Url(vapid.publicKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  assert.ok(await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, fromBase64Url(s64), te.encode(`${h64}.${p64}`)));
});

// A fake Supabase (PostgREST + Auth) and push service for the Edge Function.
function fakeServer({ due = [], pushStatus = 201 } = {}) {
  const calls = [];
  const db = { config: null, subs: [{ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', user_id: 'u1', endpoint: 'https://push.example/1', p256dh: '', auth: '' }] };
  const fetchFn = async (url, opts = {}) => {
    const u = new URL(url);
    calls.push({ method: opts.method || 'GET', url: u.pathname + u.search, body: opts.body });
    const ok = (body, status = 200) => new Response(body === null ? null : JSON.stringify(body), { status });
    if (u.hostname === 'push.example') return new Response('', { status: typeof pushStatus === 'function' ? pushStatus(u) : pushStatus });
    if (u.pathname === '/auth/v1/user') return opts.headers.Authorization === 'Bearer good' ? ok({ id: 'u1' }) : ok({}, 401);
    if (u.pathname === '/rest/v1/vault_push_config') {
      if (opts.method === 'POST') { db.config ||= JSON.parse(opts.body); return ok(null, 201); }
      return ok(db.config ? [db.config] : []);
    }
    if (u.pathname === '/rest/v1/rpc/vault_push_claim_due') { const out = due.splice(0); return ok(out); }
    if (u.pathname === '/rest/v1/vault_push_subscriptions') {
      if (opts.method === 'DELETE') return ok(null, 204);
      return ok(db.subs.filter((s) => u.search.includes(s.id) && u.search.includes(`user_id=eq.${s.user_id}`)));
    }
    if (u.pathname === '/rest/v1/vault_push_reminders') return ok(null, 201);
    return ok({ error: 'unexpected' }, 500);
  };
  return { calls, db, fetchFn };
}
const ENV = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SECRET_KEYS: '{"default":"sb_secret_test"}', SUPABASE_PUBLISHABLE_KEYS: '{"default":"sb_publishable_test"}' };
const post = (body, headers = {}) => new Request('https://x.supabase.co/functions/v1/budget-vault-reminders', { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

test('reminders function: makes its VAPID key once and hands out only the public half', async () => {
  const s = fakeServer();
  const first = await (await handle(new Request('https://x.supabase.co/functions/v1/budget-vault-reminders'), ENV, s.fetchFn)).json();
  const second = await (await handle(post({ action: 'key' }), ENV, s.fetchFn)).json();
  assert.ok(/^[A-Za-z0-9_-]{87}$/.test(first.publicKey));
  assert.equal(second.publicKey, first.publicKey);
  assert.deepEqual(Object.keys(first), ['publicKey']);
});

test('reminders function: sends what is due, drops gone devices, retries busy ones, skips stale ones', async () => {
  const b = await browser();
  const now = Date.UTC(2026, 11, 14, 17, 0);
  const row = (n, sendAt) => ({ user_id: 'u1', subscription_id: `sub-${n}`, endpoint: `https://push.example/${n}`, p256dh: b.sub.p256dh, auth: b.sub.auth, payload: 'x'.repeat(30), send_at: new Date(sendAt).toISOString() });
  const s = fakeServer({
    due: [row(1, now - 60_000), row(2, now - 60_000), row(3, now - 60_000), row(4, now - 13 * 3600_000)],
    pushStatus: (u) => ({ '/1': 201, '/2': 410, '/3': 503 }[u.pathname] || 201),
  });
  const res = await (await handle(post({ action: 'send' }), ENV, s.fetchFn, now)).json();
  assert.deepEqual(res, { sent: 1, gone: 1, failed: 0, stale: 1, retry: 1 });
  assert.ok(s.calls.some((c) => c.method === 'DELETE' && c.url.includes('vault_push_subscriptions?id=eq.sub-2')), 'gone device removed');
  const retry = s.calls.find((c) => c.method === 'POST' && c.url === '/rest/v1/vault_push_reminders');
  assert.equal(JSON.parse(retry.body)[0].subscription_id, 'sub-3');
  const pushed = s.calls.find((c) => c.url === '/1');
  assert.ok(pushed, 'sent to the push service');
});

test('reminders function: a test message needs your own sign-in and your own device', async () => {
  const b = await browser();
  const s = fakeServer();
  Object.assign(s.db.subs[0], b.sub);
  const body = { action: 'test', subscription_id: s.db.subs[0].id, payload: 'y'.repeat(40) };
  assert.equal((await handle(post(body), ENV, s.fetchFn)).status, 401);
  assert.equal((await handle(post(body, { Authorization: 'Bearer bad' }), ENV, s.fetchFn)).status, 401);
  assert.equal((await handle(post({ ...body, subscription_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }, { Authorization: 'Bearer good' }), ENV, s.fetchFn)).status, 404);
  const ok = await handle(post(body, { Authorization: 'Bearer good' }), ENV, s.fetchFn);
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { outcome: 'sent' });
});

// Budget Vault: bill reminders as phone notifications.
//
// The app works out its reminders (a bill due tomorrow, payday) on your devices,
// encrypts each one with a key that only your devices have, and stores it here with
// the time to send it. Every few minutes pg_cron calls this function with
// {action:'send'}: it hands the reminders that are due to the browsers' push
// services (Apple, Google, Mozilla), which wake the app's service worker to decrypt
// and show them. This function never sees what a reminder says.
//
//   GET, or POST {action:'key'}           the public VAPID key the app subscribes with
//   POST {action:'send'}                  send what is due (pg_cron; harmless to call)
//   POST {action:'test', subscription_id, payload}
//                                         send one message now to the caller's own device
//
// Deployed with verify_jwt = false: 'test' checks the caller's session itself.
// Plain JavaScript on purpose, so the tests run it in Node.

import { generateVapidKeys, sendPush } from './webpush.js';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

// A reminder that couldn't go out for this long is dropped rather than sent late.
export const STALE_MS = 12 * 3600_000;
const PAYLOAD = /^[A-Za-z0-9_-]{20,2000}$/;

// SUPABASE_SECRET_KEYS / SUPABASE_PUBLISHABLE_KEYS are JSON maps ({"default": "sb_..."}); the legacy keys are plain strings.
const firstKey = (raw) => {
  try { const o = JSON.parse(raw || ''); if (o && typeof o === 'object') return o.default || Object.values(o)[0] || ''; } catch { /* not JSON */ }
  return '';
};
export const keysFrom = (env) => ({
  url: String(env.SUPABASE_URL || '').replace(/\/+$/, ''),
  publishable: firstKey(env.SUPABASE_PUBLISHABLE_KEYS) || env.SUPABASE_ANON_KEY || '',
  secret: firstKey(env.SUPABASE_SECRET_KEYS) || env.SUPABASE_SERVICE_ROLE_KEY || '',
  subject: env.BUDGET_VAULT_SITE || 'https://mgnovak04-crypto.github.io/budget-vault/',
});

// PostgREST with the secret key. New sb_secret_ keys go on the apikey header only; legacy JWT keys also as Bearer.
const restWith = (k, fetchFn) => async (path, opts = {}) => {
  const headers = { apikey: k.secret, 'Content-Type': 'application/json', ...(opts.headers || {}) };
  if (!k.secret.startsWith('sb_')) headers.Authorization = `Bearer ${k.secret}`;
  const res = await fetchFn(`${k.url}/rest/v1/${path}`, { ...opts, headers });
  const txt = await res.text();
  if (!res.ok) throw new Error(`db ${res.status} ${txt.slice(0, 200)}`);
  return txt ? JSON.parse(txt) : null;
};

async function userFrom(req, k, fetchFn) {
  const auth = req.headers.get('authorization') || '';
  if (!/^Bearer\s+\S+/.test(auth)) return null;
  let res;
  try {
    res = await fetchFn(`${k.url}/auth/v1/user`, { headers: { apikey: k.publishable || req.headers.get('apikey') || '', Authorization: auth } });
  } catch { return 'down'; }
  if (res.status >= 500) return 'down';
  if (!res.ok) return null;
  const u = await res.json().catch(() => null);
  return u && typeof u.id === 'string' && u.id ? u : null;
}

/** The VAPID keys, made on first use and kept in vault_push_config (no client access). */
export async function vapidKeys(db) {
  const read = async () => (await db('vault_push_config?select=public_key,private_jwk&id=eq.1'))?.[0];
  let row = await read();
  if (!row) {
    const fresh = await generateVapidKeys();
    // Two first calls at once: the second insert is ignored and both read the winner.
    await db('vault_push_config?on_conflict=id', {
      method: 'POST',
      headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
      body: JSON.stringify({ id: 1, public_key: fresh.publicKey, private_jwk: fresh.privateJwk }),
    });
    row = await read();
  }
  return { publicKey: row.public_key, privateJwk: row.private_jwk };
}

async function deliver(db, vapid, k, sub, payload, fetchFn) {
  let status;
  try {
    status = await sendPush(sub, payload, vapid, { subject: k.subject, fetchFn });
  } catch (err) {
    console.error('budget-vault-reminders: send failed', err?.message);
    return 'retry';
  }
  if (status === 404 || status === 410) {
    // The browser unsubscribed (the app was removed, or notifications were turned off).
    await db(`vault_push_subscriptions?id=eq.${encodeURIComponent(sub.id)}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
    return 'gone';
  }
  if (status >= 200 && status < 300) return 'sent';
  console.error('budget-vault-reminders: push service answered', status);
  return status === 429 || status >= 500 ? 'retry' : 'failed';
}

export async function sendDue(db, vapid, k, fetchFn, now) {
  const due = await db('rpc/vault_push_claim_due', { method: 'POST', body: JSON.stringify({ max_rows: 200 }) }) || [];
  const result = { sent: 0, gone: 0, failed: 0, stale: 0, retry: 0 };
  const again = [];
  for (const r of due) {
    if (now - Date.parse(r.send_at) > STALE_MS) { result.stale += 1; continue; }
    const outcome = await deliver(db, vapid, k, { id: r.subscription_id, endpoint: r.endpoint, p256dh: r.p256dh, auth: r.auth }, r.payload, fetchFn);
    result[outcome] += 1;
    if (outcome === 'retry') {
      again.push({ user_id: r.user_id, subscription_id: r.subscription_id, payload: r.payload, send_at: new Date(now + 15 * 60_000).toISOString() });
    }
  }
  if (again.length) {
    await db('vault_push_reminders', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(again) }).catch(() => {});
  }
  return result;
}

export async function handle(req, env, fetchFn = fetch, now = Date.now()) {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  const k = keysFrom(env);
  if (!k.url || !k.secret) return json(500, { error: 'Server not configured' });
  const db = restWith(k, fetchFn);
  let body = {};
  if (req.method === 'POST') {
    try { body = (await req.json()) || {}; } catch { /* empty body */ }
  } else if (req.method !== 'GET') {
    return json(405, { error: 'GET or POST only' });
  }
  const action = req.method === 'GET' ? 'key' : String(body.action || '');
  try {
    if (action === 'key') return json(200, { publicKey: (await vapidKeys(db)).publicKey });
    if (action === 'send') return json(200, await sendDue(db, await vapidKeys(db), k, fetchFn, now));
    if (action === 'test') {
      const user = await userFrom(req, k, fetchFn);
      if (user === 'down') return json(503, { error: 'Sign-in service unavailable. Try again later.' });
      if (!user) return json(401, { error: 'Sign in again.' });
      const id = String(body.subscription_id || '');
      const payload = String(body.payload || '');
      if (!/^[0-9a-f-]{36}$/i.test(id) || !PAYLOAD.test(payload)) return json(400, { error: 'Bad request' });
      const rows = await db(`vault_push_subscriptions?select=id,endpoint,p256dh,auth&id=eq.${id}&user_id=eq.${encodeURIComponent(user.id)}`);
      if (!rows?.length) return json(404, { error: 'This device is not set up for reminders.' });
      const outcome = await deliver(db, await vapidKeys(db), k, rows[0], payload, fetchFn);
      return json(outcome === 'sent' ? 200 : 502, { outcome });
    }
    return json(400, { error: 'Unknown action' });
  } catch (err) {
    console.error('budget-vault-reminders', action, err?.message);
    return json(500, { error: 'Server error. Try again later.' });
  }
}

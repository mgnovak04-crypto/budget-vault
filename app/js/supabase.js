// A minimal client for the two Supabase services this app uses:
//   * Auth - passwordless sign-in with a one-time code sent by email
//   * REST - one row per user holding only encrypted data (see supabase/setup.sql)
// It is written with plain fetch() so the app loads no third-party JavaScript.

const STORAGE_KEY = 'bv.session';
const REMEMBER_DAYS = 30;
const DAY = 24 * 60 * 60 * 1000;

export class ApiError extends Error {
  constructor(message, { status = 0, code = '' } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

function storages() {
  const out = [];
  try { if (globalThis.sessionStorage) out.push(globalThis.sessionStorage); } catch { /* blocked */ }
  try { if (globalThis.localStorage) out.push(globalThis.localStorage); } catch { /* blocked */ }
  return out;
}

function isValidSession(s) {
  return Boolean(
    s && typeof s.access_token === 'string' && typeof s.refresh_token === 'string'
    && s.user && /^[0-9a-f-]{36}$/i.test(s.user.id || '')
    && (!s.remember || Date.now() - (s.login_at || 0) < REMEMBER_DAYS * DAY),
  );
}

function loadStoredSession() {
  for (const store of storages()) {
    try {
      const raw = store.getItem(STORAGE_KEY);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (isValidSession(parsed)) return parsed;
      store.removeItem(STORAGE_KEY);
    } catch { /* ignore corrupt entries */ }
  }
  return null;
}

// ---------- PKCE for emailed sign-in links ----------
// The verifier stays in this browser for up to an hour; the link's one-time code
// is useless without it, so a forwarded or intercepted link can't sign anyone in.
// The last few verifiers are kept (newest first), so the link in an email that is
// already on its way keeps working after "Send again".

const PENDING_KEY = 'bv.pending-sign-in';
const PENDING_MAX_AGE = 60 * 60 * 1000;
const PENDING_LIMIT = 3;

function base64url(bytes) {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function pkcePair() {
  const verifier = base64url(globalThis.crypto.getRandomValues(new Uint8Array(32)));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return { verifier, challenge: base64url(new Uint8Array(digest)) };
}

// Stored as the newest entry plus an `older` list, which older versions of the
// app (that read a single entry) still understand.
function savePending(list) {
  try {
    const [newest, ...older] = list.slice(0, PENDING_LIMIT);
    if (newest) globalThis.localStorage?.setItem(PENDING_KEY, JSON.stringify({ ...newest, older }));
    else globalThis.localStorage?.removeItem(PENDING_KEY);
  } catch { /* storage blocked */ }
}

function loadPending() {
  try {
    const value = JSON.parse(globalThis.localStorage?.getItem(PENDING_KEY) || 'null');
    if (!value || typeof value !== 'object') return [];
    const { older, ...newest } = value;
    return [newest, ...(Array.isArray(older) ? older : [])]
      .filter((p) => p && typeof p.verifier === 'string' && Date.now() - p.created < PENDING_MAX_AGE);
  } catch { /* corrupt entry */ }
  return [];
}

function clearPending() {
  savePending([]);
}

function friendlyError(status, body) {
  const code = (body && (body.error_code || body.code || body.error)) || '';
  const raw = (body && (body.msg || body.message || body.error_description)) || (typeof body === 'string' ? body : '');
  const codeText = String(code);
  if (['flow_state_not_found', 'flow_state_expired', 'bad_code_verifier'].includes(codeText)) {
    return new ApiError('That sign-in link has expired or was already used. Request a new one below.', { status, code: codeText });
  }
  if (codeText === 'otp_expired' || (status === 403 && /token|otp/i.test(raw))) {
    return new ApiError('That code is wrong or has expired. Check your most recent email, or send a new code.', { status, code: 'otp_invalid' });
  }
  if (codeText === 'email_address_not_authorized') {
    return new ApiError(
      "This address can't receive sign-in emails yet. Supabase's built-in email service only sends to "
      + 'members of your Supabase project. Set up custom SMTP to invite others (see docs/SETUP.md).',
      { status, code: codeText },
    );
  }
  if (codeText === 'signup_disabled' || codeText === 'otp_disabled') {
    return new ApiError('New accounts are turned off for this app.', { status, code: codeText });
  }
  if (codeText === 'email_address_invalid' || codeText === 'validation_failed') {
    return new ApiError('Please enter a valid email address.', { status, code: codeText });
  }
  if (status === 429 || /rate limit/i.test(raw)) {
    const seconds = raw.match(/(\d+)\s*seconds?/);
    return new ApiError(
      seconds
        ? `For security, please wait ${seconds[1]} seconds before requesting another code.`
        : 'Too many sign-in emails were sent recently. Please wait before asking for another - with '
          + "Supabase's built-in email service this can take up to an hour. If a sign-in email already "
          + 'arrived, you can still use its link.',
      { status: 429, code: codeText || 'rate_limited' },
    );
  }
  if (status >= 500) return new ApiError('The server had a problem. Please try again in a moment.', { status, code: codeText });
  return new ApiError(raw || `Request failed (${status}).`, { status, code: codeText });
}

/**
 * Reads what someone pasted into the sign-in code box:
 *   { kind: 'otp', value }   - the 6-10 digit code from the email
 *   { kind: 'link', value }  - the one-time code an emailed link leads to, shown on
 *                              the "finish signing in" screen (or a URL with ?code=)
 *   { kind: 'email-link' }   - the link from the email itself, which must be opened
 *   null                     - anything else
 * The link code is useless without the PKCE verifier kept by the browser or app that
 * asked for the email, so it can be shown and pasted across apps on one phone.
 */
export function parseSignInInput(text) {
  const value = String(text ?? '').trim();
  const digits = value.replace(/\s/g, '');
  if (/^\d{6,10}$/.test(digits)) return { kind: 'otp', value: digits };
  if (/\/auth\/v1\/verify\b|[?&]token=/.test(value)) return { kind: 'email-link' };
  const fromUrl = /[?&]code=([A-Za-z0-9_-]{16,256})(?:[&#\s]|$)/.exec(value);
  if (fromUrl) return { kind: 'link', value: fromUrl[1] };
  if (/^[A-Za-z0-9_-]{16,256}$/.test(value)) return { kind: 'link', value };
  return null;
}

export function createClient({ url, key }) {
  const base = String(url).replace(/\/+$/, '');
  let session = loadStoredSession();
  let refreshing = null;
  const signedOutListeners = new Set();

  function persist(next) {
    for (const store of storages()) {
      try { store.removeItem(STORAGE_KEY); } catch { /* ignore */ }
    }
    if (!next) return;
    // "Remember this device" keeps the session for up to 30 days; otherwise it
    // lives only as long as this browser tab.
    const target = next.remember ? globalThis.localStorage : globalThis.sessionStorage;
    try { target?.setItem(STORAGE_KEY, JSON.stringify(next)); } catch { /* storage full or blocked */ }
  }

  function setSession(next) {
    session = next;
    persist(next);
  }

  function signedOut() {
    const had = Boolean(session);
    setSession(null);
    if (had) for (const fn of signedOutListeners) fn();
  }

  async function request(path, { method = 'GET', body, token, headers = {} } = {}) {
    const h = { apikey: key, Accept: 'application/json', ...headers };
    if (body !== undefined) h['Content-Type'] = 'application/json';
    if (token) h.Authorization = `Bearer ${token}`;
    let res;
    try {
      res = await fetch(base + path, {
        method,
        headers: h,
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: 'no-store',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      });
    } catch {
      throw new ApiError("Can't reach the server. Check your internet connection and try again.", { code: 'network' });
    }
    const text = await res.text();
    let data = null;
    if (text) {
      try { data = JSON.parse(text); } catch { data = text; }
    }
    if (!res.ok) throw friendlyError(res.status, data);
    return data;
  }

  function fromTokenResponse(data, extra) {
    if (!data || !data.access_token || !data.refresh_token || !data.user?.id) {
      throw new ApiError('Unexpected response from the sign-in server.');
    }
    const expiresAt = data.expires_at ? data.expires_at * 1000 : Date.now() + (data.expires_in || 3600) * 1000;
    return {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: expiresAt,
      user: { id: data.user.id, email: data.user.email || '' },
      ...extra,
    };
  }

  async function refresh() {
    if (refreshing) return refreshing;
    refreshing = (async () => {
      if (!session) throw new ApiError('You are signed out.', { status: 401, code: 'signed_out' });
      // Another tab may already have rotated the refresh token; adopt its session.
      const stored = loadStoredSession();
      if (stored && stored.user.id === session.user.id && stored.expires_at > session.expires_at) {
        session = stored;
        if (session.expires_at - Date.now() > 60_000) return session;
      }
      try {
        const data = await request('/auth/v1/token?grant_type=refresh_token', {
          method: 'POST',
          body: { refresh_token: session.refresh_token },
        });
        setSession(fromTokenResponse(data, { remember: session.remember, login_at: session.login_at }));
        return session;
      } catch (err) {
        if (err.status >= 400 && err.status < 500) signedOut();
        throw err;
      }
    })();
    try {
      return await refreshing;
    } finally {
      refreshing = null;
    }
  }

  async function accessToken() {
    if (!session) throw new ApiError('You are signed out.', { status: 401, code: 'signed_out' });
    if (session.expires_at - Date.now() < 60_000) await refresh();
    return session.access_token;
  }

  async function authed(path, options = {}) {
    try {
      return await request(path, { ...options, token: await accessToken() });
    } catch (err) {
      if (err.status !== 401 || !session) throw err;
      await refresh();
      return request(path, { ...options, token: await accessToken() });
    }
  }

  function userId() {
    if (!session) throw new ApiError('You are signed out.', { status: 401, code: 'signed_out' });
    return encodeURIComponent(session.user.id);
  }

  return {
    get user() {
      return session ? session.user : null;
    },

    /** True when this device was remembered at sign-in (the session survives closing the app). */
    get remember() {
      return Boolean(session?.remember);
    },

    onSignedOut(fn) {
      signedOutListeners.add(fn);
      return () => signedOutListeners.delete(fn);
    },

    /**
     * Emails a one-time sign-in link (and a code, if the email template includes
     * one). Creates the account on first use. Uses PKCE: the link only completes
     * sign-in in this browser, which holds the secret verifier.
     */
    async sendCode(email, { remember = false, redirectTo } = {}) {
      const { verifier, challenge } = await pkcePair();
      savePending([{ verifier, email, remember, created: Date.now() }, ...loadPending()]);
      const query = redirectTo ? `?redirect_to=${encodeURIComponent(redirectTo)}` : '';
      try {
        return await request(`/auth/v1/otp${query}`, {
          method: 'POST',
          body: { email, create_user: true, code_challenge: challenge, code_challenge_method: 's256' },
        });
      } catch (err) {
        // The server refused (for example a rate limit), so no email carries this
        // verifier. After a network error the email may still be on its way.
        if (err.status) savePending(loadPending().filter((p) => p.verifier !== verifier));
        throw err;
      }
    },

    async verifyCode(email, code, { remember = false } = {}) {
      const data = await request('/auth/v1/verify', {
        method: 'POST',
        body: { type: 'email', email, token: code },
      });
      clearPending();
      setSession(fromTokenResponse(data, { remember, login_at: Date.now() }));
      return session.user;
    },

    /** Completes sign-in from an emailed link (?code=... in the URL). */
    async exchangeLinkCode(authCode) {
      const pending = loadPending();
      if (!pending.length) {
        throw new ApiError('Open the sign-in link in the same browser where you asked for it, or request a new link here.', { code: 'pkce_missing' });
      }
      // The newest request is the likeliest match; older ones cover a link from an
      // earlier email. Only a verifier mismatch is worth trying the next one.
      let failure;
      for (const { verifier, remember } of pending) {
        try {
          const data = await request('/auth/v1/token?grant_type=pkce', {
            method: 'POST',
            body: { auth_code: authCode, code_verifier: verifier },
          });
          clearPending();
          setSession(fromTokenResponse(data, { remember, login_at: Date.now() }));
          return session.user;
        } catch (err) {
          failure = err;
          if (err.code !== 'bad_code_verifier') break;
        }
      }
      throw failure;
    },

    /** Completes sign-in from an older-style link that puts tokens in the URL fragment. */
    async adoptLinkTokens({ access_token: accessToken, refresh_token: refreshToken, expires_in: expiresIn, expires_at: expiresAt }) {
      const user = await request('/auth/v1/user', { token: accessToken });
      const [pending] = loadPending();
      clearPending();
      setSession(fromTokenResponse(
        { access_token: accessToken, refresh_token: refreshToken, expires_in: Number(expiresIn), expires_at: Number(expiresAt) || undefined, user },
        { remember: pending?.remember ?? false, login_at: Date.now() },
      ));
      return session.user;
    },

    /** scope: 'local' (this device) or 'global' (every device). */
    async signOut(scope = 'local') {
      let token = null;
      try { token = await accessToken(); } catch { /* already signed out */ }
      setSession(null);
      if (token) {
        try {
          await request(`/auth/v1/logout?scope=${scope === 'global' ? 'global' : 'local'}`, { method: 'POST', token });
        } catch { /* the local session is gone either way */ }
      }
    },

    vaults: {
      async get() {
        const rows = await authed(`/rest/v1/vaults?select=*&user_id=eq.${userId()}`);
        return Array.isArray(rows) && rows.length ? rows[0] : null;
      },
      /** The version and time of the last save, without the data: a cheap check for changes. */
      async peek() {
        const rows = await authed(`/rest/v1/vaults?select=version,updated_at&user_id=eq.${userId()}`);
        return Array.isArray(rows) && rows.length ? { version: rows[0].version, updated_at: rows[0].updated_at } : null;
      },
      async create(row) {
        const rows = await authed('/rest/v1/vaults', {
          method: 'POST',
          body: { ...row, user_id: session.user.id, version: 1 },
          headers: { Prefer: 'return=representation' },
        });
        return rows[0];
      },
      /**
       * Optimistic update: replaces the row only while it is still the copy `expected`
       * describes (same version and time of last save), so a save never lands on a copy
       * this device hasn't seen - not even a vault that was started over and is back at
       * version 1. Otherwise fails with code 'version_conflict'.
       */
      async update(expected, patch) {
        const version = Number(expected.version);
        const savedAt = encodeURIComponent(String(expected.updated_at));
        const rows = await authed(`/rest/v1/vaults?user_id=eq.${userId()}&version=eq.${version}&updated_at=eq.${savedAt}`, {
          method: 'PATCH',
          body: { ...patch, version: version + 1 },
          headers: { Prefer: 'return=representation' },
        });
        if (!Array.isArray(rows) || rows.length === 0) {
          throw new ApiError('Your data was changed on another device.', { status: 409, code: 'version_conflict' });
        }
        return rows[0];
      },
      async remove() {
        await authed(`/rest/v1/vaults?user_id=eq.${userId()}`, { method: 'DELETE' });
      },
    },

    /** Bill reminders (see reminders.js and supabase/reminders.sql). */
    push: {
      /** The server's public key that browsers subscribe with. */
      async vapidKey() {
        const data = await request('/functions/v1/budget-vault-reminders', { method: 'POST', body: { action: 'key' } });
        if (!data || typeof data.publicKey !== 'string') throw new ApiError('Reminders are not set up on the server yet.', { code: 'push_unavailable' });
        return data;
      },
      /** Registers this browser's push subscription; returns its id. */
      async addDevice({ endpoint, p256dh, auth }) {
        const rows = await authed('/rest/v1/vault_push_subscriptions?on_conflict=user_id,endpoint', {
          method: 'POST',
          body: { endpoint, p256dh, auth, user_id: session.user.id },
          headers: { Prefer: 'resolution=ignore-duplicates,return=representation' },
        });
        if (Array.isArray(rows) && rows[0]?.id) return rows[0].id;
        // Already registered (the insert was ignored): look it up.
        const found = await authed(`/rest/v1/vault_push_subscriptions?select=id&user_id=eq.${userId()}&endpoint=eq.${encodeURIComponent(endpoint)}`);
        if (!found?.[0]?.id) throw new ApiError("Couldn't register this device for reminders.");
        return found[0].id;
      },
      async removeDevice(id) {
        await authed(`/rest/v1/vault_push_subscriptions?id=eq.${encodeURIComponent(id)}&user_id=eq.${userId()}`, { method: 'DELETE' });
      },
      async deviceIds() {
        const rows = await authed(`/rest/v1/vault_push_subscriptions?select=id&user_id=eq.${userId()}`);
        return Array.isArray(rows) ? rows.map((r) => r.id) : [];
      },
      /** Replaces every waiting reminder with `rows` ({ subscription_id, send_at, payload }). */
      async replaceReminders(rows) {
        await authed(`/rest/v1/vault_push_reminders?user_id=eq.${userId()}`, { method: 'DELETE' });
        for (let i = 0; i < rows.length; i += 200) {
          await authed('/rest/v1/vault_push_reminders', {
            method: 'POST',
            body: rows.slice(i, i + 200).map((r) => ({ ...r, user_id: session.user.id })),
            headers: { Prefer: 'return=minimal' },
          });
        }
      },
      async test(subscriptionId, payload) {
        return authed('/functions/v1/budget-vault-reminders', { method: 'POST', body: { action: 'test', subscription_id: subscriptionId, payload } });
      },
    },

    /** Permanently deletes the account and its vault (see delete_my_account in setup.sql). */
    async deleteAccount() {
      await authed('/rest/v1/rpc/delete_my_account', { method: 'POST', body: {} });
      setSession(null);
    },
  };
}

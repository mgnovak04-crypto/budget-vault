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

function friendlyError(status, body) {
  const code = (body && (body.error_code || body.code || body.error)) || '';
  const raw = (body && (body.msg || body.message || body.error_description)) || (typeof body === 'string' ? body : '');
  const codeText = String(code);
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
        : 'Too many emails were sent recently. Please wait a few minutes and try again.',
      { status: 429, code: codeText || 'rate_limited' },
    );
  }
  if (status >= 500) return new ApiError('The server had a problem. Please try again in a moment.', { status, code: codeText });
  return new ApiError(raw || `Request failed (${status}).`, { status, code: codeText });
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

    onSignedOut(fn) {
      signedOutListeners.add(fn);
      return () => signedOutListeners.delete(fn);
    },

    /** Emails a one-time sign-in code. Creates the account on first use. */
    async sendCode(email) {
      return request('/auth/v1/otp', { method: 'POST', body: { email, create_user: true } });
    },

    async verifyCode(email, code, { remember = false } = {}) {
      const data = await request('/auth/v1/verify', {
        method: 'POST',
        body: { type: 'email', email, token: code },
      });
      setSession(fromTokenResponse(data, { remember, login_at: Date.now() }));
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
      async create(row) {
        const rows = await authed('/rest/v1/vaults', {
          method: 'POST',
          body: { ...row, user_id: session.user.id, version: 1 },
          headers: { Prefer: 'return=representation' },
        });
        return rows[0];
      },
      /** Optimistic update: fails with code 'version_conflict' if another device saved first. */
      async update(expectedVersion, patch) {
        const rows = await authed(`/rest/v1/vaults?user_id=eq.${userId()}&version=eq.${Number(expectedVersion)}`, {
          method: 'PATCH',
          body: { ...patch, version: Number(expectedVersion) + 1 },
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

    /** Permanently deletes the account and its vault (see delete_my_account in setup.sql). */
    async deleteAccount() {
      await authed('/rest/v1/rpc/delete_my_account', { method: 'POST', body: {} });
      setSession(null);
    },
  };
}

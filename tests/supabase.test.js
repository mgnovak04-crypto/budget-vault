import { test, assert } from './harness.js';
import { createClient, ApiError, parseSignInInput } from '../app/js/supabase.js';

const USER_ID = '7f1c9c1e-2b44-4a8e-9a55-0c1d2e3f4a5b';
const PENDING_KEY = 'bv.pending-sign-in';

function fakeStorage() {
  const data = new Map();
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => { data.set(key, String(value)); },
    removeItem: (key) => { data.delete(key); },
  };
}

async function challengeOf(verifier) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  let binary = '';
  for (const b of new Uint8Array(digest)) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Runs `fn` against a fake Supabase Auth server, with throwaway browser storage.
 * `answers` says how each sign-in email request goes: 'sent', 'limited' (429) or
 * 'lost' (the reply never arrives). Set `server.link` to the code challenge of the
 * email whose link gets opened.
 */
async function withFakeAuth(answers, fn) {
  const names = ['fetch', 'localStorage', 'sessionStorage'];
  const saved = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  const server = { challenges: [], link: null, tokenCalls: 0, requests: [], vaults: [] };
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  async function fakeFetch(url, init) {
    server.requests.push(url);
    const { pathname, searchParams } = new URL(url);
    const body = init.body ? JSON.parse(init.body) : {};
    if (pathname === '/auth/v1/otp') {
      const answer = answers[server.challenges.length] || 'sent';
      server.challenges.push(answer === 'limited' ? null : body.code_challenge);
      if (answer === 'limited') return reply(429, { code: 429, error_code: 'over_email_send_rate_limit', msg: 'email rate limit exceeded' });
      if (answer === 'lost') throw new TypeError('Failed to fetch');
      return reply(200, {});
    }
    if (pathname === '/auth/v1/token' && searchParams.get('grant_type') === 'pkce') {
      server.tokenCalls += 1;
      if (await challengeOf(body.code_verifier) !== server.link) {
        return reply(400, { code: 400, error_code: 'bad_code_verifier', msg: 'code challenge does not match previously saved code verifier' });
      }
      return reply(200, { access_token: 'access', refresh_token: 'refresh', expires_in: 3600, user: { id: USER_ID, email: 'me@example.com' } });
    }
    if (pathname === '/rest/v1/vaults' && (init.method || 'GET') === 'GET') return reply(200, server.vaults);
    if (pathname === '/rest/v1/vaults' && init.method === 'PATCH') return reply(200, server.patched || []);
    return reply(404, { msg: `unexpected request ${pathname}` });
  }
  const install = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  install('fetch', fakeFetch);
  install('localStorage', fakeStorage());
  install('sessionStorage', fakeStorage());
  try {
    await fn(server, createClient({ url: 'https://example.supabase.co', key: 'sb_publishable_test' }));
  } finally {
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
}

test('a refused "Send again" keeps the link in the first email working', () => withFakeAuth(['sent', 'limited'], async (server, client) => {
  await client.sendCode('me@example.com', { remember: true });
  await assert.rejects(() => client.sendCode('me@example.com'), ApiError);
  server.link = server.challenges[0];
  const user = await client.exchangeLinkCode('auth-code');
  assert.equal(user.id, USER_ID);
  assert.equal(server.tokenCalls, 1, 'tries the right verifier first');
  assert.equal(globalThis.localStorage.getItem(PENDING_KEY), null, 'forgets the verifiers once signed in');
}));

test('when a reply is lost, the link from the earlier email still signs in', () => withFakeAuth(['sent', 'lost'], async (server, client) => {
  await client.sendCode('me@example.com');
  await assert.rejects(() => client.sendCode('me@example.com'), ApiError);
  server.link = server.challenges[0];
  const user = await client.exchangeLinkCode('auth-code');
  assert.equal(user.id, USER_ID);
  assert.equal(server.tokenCalls, 2, 'tries the newest verifier, then the earlier one');
}));

test('sign-in links stay compatible with the previous version of the app', () => withFakeAuth([], async (server, client) => {
  // The newest request is stored where the previous version looks for it...
  await client.sendCode('me@example.com');
  const stored = JSON.parse(globalThis.localStorage.getItem(PENDING_KEY));
  assert.equal(await challengeOf(stored.verifier), server.challenges[0]);
  // ...and a sign-in the previous version started still completes.
  const verifier = 'v'.repeat(43);
  globalThis.localStorage.setItem(PENDING_KEY, JSON.stringify({ verifier, email: 'me@example.com', remember: false, created: Date.now() }));
  server.link = await challengeOf(verifier);
  assert.equal((await client.exchangeLinkCode('auth-code')).id, USER_ID);
}));

test('a link opened in another browser explains what to do', () => withFakeAuth([], async (server, client) => {
  let error;
  try {
    await client.exchangeLinkCode('auth-code');
  } catch (err) {
    error = err;
  }
  assert.equal(error?.code, 'pkce_missing');
  assert.equal(server.tokenCalls, 0);
}));

test('the sign-in code box tells an emailed code, a code from a link and the email link apart', () => {
  assert.deepEqual(parseSignInInput(' 1234 5678 '), { kind: 'otp', value: '12345678' });
  assert.deepEqual(parseSignInInput('123456'), { kind: 'otp', value: '123456' });
  const code = '3f1c9c1e-2b44-4a8e-9a55-0c1d2e3f4a5b';
  assert.deepEqual(parseSignInInput(code), { kind: 'link', value: code });
  assert.deepEqual(parseSignInInput(` ${code}\n`), { kind: 'link', value: code }, 'copied with stray whitespace');
  assert.deepEqual(parseSignInInput(`https://example.github.io/budget-vault/?code=${code}`), { kind: 'link', value: code }, 'the whole address');
  assert.deepEqual(
    parseSignInInput('https://abc.supabase.co/auth/v1/verify?token=pkce_1a2b&type=magiclink&redirect_to=https%3A%2F%2Fexample.github.io'),
    { kind: 'email-link' },
  );
  assert.equal(parseSignInInput(''), null);
  assert.equal(parseSignInInput('12345'), null, 'too short for a code');
  assert.equal(parseSignInInput('Call +47 99 99 99 99 to finish'), null, 'free text is never treated as a code');
  assert.equal(parseSignInInput('<img src=x>'), null);
});

test('a code pasted into the Home Screen app signs in with the secret kept there', () => withFakeAuth(['sent'], async (server, client) => {
  await client.sendCode('me@example.com', { remember: true });
  server.link = server.challenges[0];
  // The link opened in Safari, which showed the code; it is pasted back into the app.
  const entry = parseSignInInput('  3f1c9c1e-2b44-4a8e-9a55-0c1d2e3f4a5b \n');
  assert.equal(entry.kind, 'link');
  const user = await client.exchangeLinkCode(entry.value);
  assert.equal(user.id, USER_ID);
  assert.equal(server.tokenCalls, 1);
  assert.equal(globalThis.localStorage.getItem(PENDING_KEY), null, 'the used secret is cleared');
}));

test('checking for changes asks only for the version and time of the last save', () => withFakeAuth(['sent'], async (server, client) => {
  assert.equal(client.remember, false);
  await client.sendCode('me@example.com', { remember: true });
  server.link = server.challenges[0];
  await client.exchangeLinkCode('auth-code-from-the-link');
  assert.equal(client.remember, true);
  server.vaults = [{ version: 7, updated_at: '2026-12-13T10:00:00+00:00' }];
  assert.deepEqual(await client.vaults.peek(), { version: 7, updated_at: '2026-12-13T10:00:00+00:00' });
  const asked = new URL(server.requests.at(-1));
  assert.equal(asked.searchParams.get('select'), 'version,updated_at');
  assert.equal(asked.searchParams.get('user_id'), `eq.${USER_ID}`);
  server.vaults = [];
  assert.equal(await client.vaults.peek(), null);
}));

test('a save only replaces the exact copy it was based on', () => withFakeAuth(['sent'], async (server, client) => {
  await client.sendCode('me@example.com', { remember: false });
  server.link = server.challenges[0];
  await client.exchangeLinkCode('auth-code-from-the-link');
  server.patched = [{ version: 4, updated_at: '2026-12-13T10:00:01.5+00:00' }];
  const saved = await client.vaults.update({ version: 3, updated_at: '2026-12-13T10:00:00.123456+00:00' }, { ciphertext: 'c' });
  assert.equal(saved.version, 4);
  const asked = new URL(server.requests.at(-1));
  assert.equal(asked.searchParams.get('version'), 'eq.3');
  assert.equal(asked.searchParams.get('updated_at'), 'eq.2026-12-13T10:00:00.123456+00:00');
  server.patched = [];
  await assert.rejects(() => client.vaults.update({ version: 4, updated_at: 'x' }, { ciphertext: 'c' }), ApiError);
}));

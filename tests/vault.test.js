import { test, assert } from './harness.js';
import { createVaultSession, openVaultData } from '../app/js/vault.js';
import { createVaultKeys, encryptData, decryptData } from '../app/js/crypto.js';
import { createEmptyData, normalizeData } from '../app/js/store.js';
import { createDeviceStore } from '../app/js/device.js';
import { ApiError } from '../app/js/supabase.js';

const USER = '7f1c9c1e-2b44-4a8e-9a55-0c1d2e3f4a5b';
const tx = (id, amount) => ({ id, date: '2026-12-10', type: 'expense', amount, categoryId: 'groceries', note: '' });
const ids = (list) => list.map((x) => x.id).sort();
let keys;
const vaultKeys = () => (keys ??= createVaultKeys('correct horse battery staple', USER, { iterations: 10_000 }));

// Stands in for the Supabase vaults table: one row; a save must name the version and
// time of the copy it replaces, like vaults.update in supabase.js.
function fakeServer(row) {
  const server = {
    row,
    online: true,
    calls: [],
    async peek() { use('peek'); return server.row && { version: server.row.version, updated_at: server.row.updated_at }; },
    async get() { use('get'); return server.row && { ...server.row }; },
    async update(expected, patch) {
      use('update');
      if (!server.row || server.row.version !== expected.version || server.row.updated_at !== expected.updated_at) {
        throw new ApiError('Your data was changed on another device.', { status: 409, code: 'version_conflict' });
      }
      server.row = { ...server.row, ...patch, version: server.row.version + 1, updated_at: `t${server.row.version + 1}` };
      return { ...server.row };
    },
  };
  function use(name) {
    server.calls.push(name);
    if (!server.online) throw new ApiError("Can't reach the server.", { code: 'network' });
  }
  return server;
}

// A device copy that reports it was written to lasting storage.
function lastingDevice() {
  const store = createDeviceStore({ indexedDB: null });
  return { ...store, put: async (record) => { await store.put(record); return true; } };
}

async function setup({ keepCopy = true, device = createDeviceStore({ indexedDB: null }) } = {}) {
  const { vaultKey } = await vaultKeys();
  const start = createEmptyData(new Date('2026-12-01T00:00:00Z'));
  start.transactions.push(tx('t1', 1000));
  const startData = normalizeData(start);
  const row = { user_id: USER, kdf: {}, wrapped_key: 'w', recovery_wrapped_key: 'r', ciphertext: await encryptData(vaultKey, startData, USER), version: 1, updated_at: 't1' };
  const server = fakeServer({ ...row });
  const env = { vaultKey, server, device, statuses: [], remote: 0, gone: null };
  env.lastStatus = () => env.statuses.at(-1);
  env.open = (options = {}) => createVaultSession({
    client: { vaults: server },
    userId: USER,
    vaultKey,
    row: { ...row },
    synced: normalizeData(startData),
    data: normalizeData(startData),
    device,
    keepCopy,
    onStatus: (state, info) => env.statuses.push({ state, ...info }),
    onRemoteChange: () => { env.remote += 1; },
    onGone: (reason) => { env.gone = reason; },
    isBusy: () => false,
    ...options,
  });
  // The other device saves straight to the server.
  env.otherDeviceSaves = async (change) => {
    const data = normalizeData(await decryptData(vaultKey, server.row.ciphertext, USER));
    change(data);
    const n = server.row.version + 1;
    server.row = { ...server.row, ciphertext: await encryptData(vaultKey, data, USER), version: n, updated_at: `t${n}` };
  };
  env.saved = async () => normalizeData(await decryptData(vaultKey, server.row.ciphertext, USER));
  return env;
}

test('a save that loses the race merges both devices\' changes instead of asking', async () => {
  const env = await setup();
  const session = env.open();
  await env.otherDeviceSaves((d) => d.transactions.push(tx('there', 200)));
  session.update((d) => d.transactions.push(tx('here', 100)));
  await session.flush();
  assert.deepEqual(ids((await env.saved()).transactions), ['here', 't1', 'there']);
  assert.deepEqual(ids(session.data.transactions), ['here', 't1', 'there']);
  assert.equal(env.lastStatus().state, 'saved');
  assert.ok(!env.statuses.some((s) => s.state === 'conflict'));
  session.lock();
});

test('sync brings in the other device\'s changes and keeps unsaved ones here', async () => {
  const env = await setup();
  const session = env.open();
  session.update((d) => d.transactions.push(tx('here', 100)));
  await env.otherDeviceSaves((d) => d.transactions.push(tx('there', 200)));
  assert.equal(await session.sync(), true);
  assert.equal(env.remote, 1);
  assert.deepEqual(ids(session.data.transactions), ['here', 't1', 'there']);
  await session.flush();
  assert.deepEqual(ids((await env.saved()).transactions), ['here', 't1', 'there']);
  session.lock();
});

test('sync only asks for the version when nothing changed', async () => {
  const env = await setup();
  const session = env.open();
  assert.equal(await session.sync(), false);
  assert.deepEqual(env.server.calls, ['peek']);
  assert.equal(env.remote, 0);
  session.lock();
});

test('sync waits while the user is editing', async () => {
  const env = await setup();
  let editing = true;
  const session = env.open({ isBusy: () => editing });
  await env.otherDeviceSaves((d) => d.transactions.push(tx('there', 200)));
  assert.equal(await session.sync(), false);
  assert.deepEqual(ids(session.data.transactions), ['t1']);
  editing = false;
  assert.equal(await session.sync(), true);
  assert.deepEqual(ids(session.data.transactions), ['t1', 'there']);
  session.lock();
});

test('offline changes are kept on this device', async () => {
  const env = await setup({ device: lastingDevice() });
  const session = env.open();
  env.server.online = false;
  session.update((d) => d.transactions.push(tx('offline', 300)));
  await session.flush().catch(() => {});
  assert.equal(env.lastStatus().state, 'offline');
  assert.equal(env.lastStatus().kept, true);
  const record = await env.device.get(USER);
  const pending = normalizeData(await decryptData(env.vaultKey, record.pending, USER));
  assert.deepEqual(ids(pending.transactions), ['offline', 't1']);
  assert.ok(session.hasUnsaved);
  session.lock();
});

test('without lasting storage, offline changes are reported as not kept', async () => {
  const env = await setup();
  const session = env.open();
  env.server.online = false;
  session.update((d) => d.transactions.push(tx('offline', 300)));
  await session.flush().catch(() => {});
  assert.equal(env.lastStatus().state, 'offline');
  assert.equal(env.lastStatus().kept, false);
  session.lock();
});

test('an offline change survives closing the app and is merged with newer saves', async () => {
  const env = await setup();
  const first = env.open();
  env.server.online = false;
  first.update((d) => d.transactions.push(tx('offline', 300)));
  await first.flush().catch(() => {});
  first.lock();
  env.server.online = true;
  await env.otherDeviceSaves((d) => d.transactions.push(tx('there', 200)));

  const row = { ...env.server.row };
  const opened = await openVaultData({ vaultKey: env.vaultKey, userId: USER, row, record: await env.device.get(USER) });
  assert.equal(opened.dirty, true);
  assert.deepEqual(ids(opened.data.transactions), ['offline', 't1', 'there']);
  assert.deepEqual(ids(opened.synced.transactions), ['t1', 'there']);

  const second = env.open({ row, synced: opened.synced, data: opened.data, dirty: opened.dirty });
  await second.flush();
  assert.deepEqual(ids((await env.saved()).transactions), ['offline', 't1', 'there']);
  assert.equal((await env.device.get(USER)).pending, null);
  assert.equal(env.lastStatus().cameBack, false);
  second.lock();
});

test('saving after being offline reports that the changes went up', async () => {
  const env = await setup();
  const session = env.open();
  env.server.online = false;
  session.update((d) => d.transactions.push(tx('offline', 300)));
  await session.flush().catch(() => {});
  env.server.online = true;
  await session.flush();
  assert.equal(env.lastStatus().state, 'saved');
  assert.equal(env.lastStatus().cameBack, true);
  session.lock();
});

test('a copy left on the device from a replaced vault is ignored', async () => {
  const env = await setup();
  const other = await createVaultKeys('a different password', USER, { iterations: 10_000 });
  const record = { userId: USER, row: { ciphertext: 'x' }, pending: await encryptData(other.vaultKey, createEmptyData(), USER) };
  const opened = await openVaultData({ vaultKey: env.vaultKey, userId: USER, row: env.server.row, record });
  assert.equal(opened.dirty, false);
  assert.deepEqual(ids(opened.data.transactions), ['t1']);
});

test('a vault replaced on another device is never overwritten', async () => {
  const env = await setup();
  const session = env.open();
  const other = await createVaultKeys('a different password', USER, { iterations: 10_000 });
  // Erased and created again on the other device: a new key, and the version is 1 again.
  env.server.row = { ...env.server.row, ciphertext: await encryptData(other.vaultKey, createEmptyData(), USER), version: 1, updated_at: 'new' };
  const fresh = env.server.row.ciphertext;
  session.update((d) => d.transactions.push(tx('here', 100)));
  await session.flush().catch(() => {});
  assert.equal(env.gone, 'replaced');
  assert.equal(env.server.row.ciphertext, fresh);
  session.lock();
});

test('a vault deleted on another device is reported', async () => {
  const env = await setup();
  const session = env.open();
  env.server.row = null;
  await session.sync().catch(() => {});
  assert.equal(env.gone, 'deleted');
  session.lock();
});

test('changing keys after another device saved keeps that device\'s changes', async () => {
  const env = await setup();
  const session = env.open();
  await env.otherDeviceSaves((d) => d.transactions.push(tx('there', 200)));
  await session.updateKeys({ recovery_wrapped_key: 'r2' });
  assert.equal(env.server.row.recovery_wrapped_key, 'r2');
  assert.deepEqual(ids((await env.saved()).transactions), ['t1', 'there']);
  assert.deepEqual(ids(session.data.transactions), ['t1', 'there']);
  session.lock();
});

test('remembered devices keep an up-to-date copy; others drop it once saved', async () => {
  const kept = await setup();
  const a = kept.open();
  a.update((d) => d.transactions.push(tx('here', 100)));
  await a.flush();
  const record = await kept.device.get(USER);
  assert.equal(record.pending, null);
  assert.equal(record.row.version, 2);
  a.lock();

  const dropped = await setup({ keepCopy: false });
  const b = dropped.open();
  b.update((d) => d.transactions.push(tx('here', 100)));
  await b.flush();
  assert.equal(await dropped.device.get(USER), null);
  b.lock();
});

test('locking while a check is running is not mistaken for a replaced vault', async () => {
  const env = await setup();
  const session = env.open();
  await env.otherDeviceSaves((d) => d.transactions.push(tx('there', 200)));
  const get = env.server.get;
  env.server.get = async () => { session.lock(); return get(); };
  await session.sync().catch(() => {});
  assert.equal(env.gone, null);
  assert.equal(session.data, null);
});

test('changing keys while locked does not unlock the session', async () => {
  const env = await setup();
  const session = env.open();
  const update = env.server.update;
  env.server.update = async (...args) => { const row = await update(...args); session.lock(); return row; };
  await session.updateKeys({ recovery_wrapped_key: 'r2' }, env.vaultKey).catch(() => {});
  session.update((d) => d.transactions.push(tx('after-lock', 1)));
  assert.equal(session.data, null);
});

test('while offline, a new change shows as offline and not yet kept until it is written', async () => {
  const env = await setup({ device: lastingDevice() });
  const session = env.open();
  env.server.online = false;
  await session.sync().catch(() => {});
  assert.equal(env.lastStatus().state, 'offline');
  session.update((d) => d.transactions.push(tx('offline', 300)));
  assert.equal(env.lastStatus().state, 'offline');
  assert.equal(env.lastStatus().kept, false);
  assert.equal(env.lastStatus().unsaved, true);
  await session.flush().catch(() => {});
  assert.equal(env.lastStatus().state, 'offline');
  assert.equal(env.lastStatus().kept, true);
  session.lock();
});

test('a save from an older app version on the other device doesn\'t lose the payday', async () => {
  const env = await setup();
  const session = env.open();
  session.update((d) => d.incomes.push({ id: 'pay', name: 'Salary', amount: 3200000, frequency: 'monthly', payDay: 15, payDate: '', payEarly: true }));
  await session.flush();
  // The other device runs the version before paydays: it drops the fields it doesn't
  // know, and saves a purchase.
  const { vaultKey, server } = env;
  const old = await decryptData(vaultKey, server.row.ciphertext, USER);
  for (const income of old.incomes) { delete income.payDay; delete income.payDate; delete income.payEarly; }
  old.transactions.push(tx('there', 200));
  const n = server.row.version + 1;
  server.row = { ...server.row, ciphertext: await encryptData(vaultKey, old, USER), version: n, updated_at: `t${n}` };

  assert.equal(await session.sync(), true);
  assert.equal(session.data.incomes[0].payDay, 15);
  assert.deepEqual(ids(session.data.transactions), ['t1', 'there']);
  await session.flush();
  const saved = await env.saved();
  assert.equal(saved.incomes[0].payDay, 15, 'put back on the server');
  assert.deepEqual(ids(saved.transactions), ['t1', 'there']);
  session.lock();
});

test('a change gives new records every field, and keeps the data object the page holds', async () => {
  const env = await setup();
  const session = env.open();
  const held = session.data;
  session.update((d) => { d.bills.push({ id: 'b1', name: 'Rent', amount: 100, frequency: 'monthly', dueDay: 1 }); });
  assert.equal(session.data, held, 'same object');
  assert.deepEqual(held.bills[0].payments, []);
  assert.deepEqual(held.bills[0].aliases, []);
  assert.deepEqual(held.bills[0].paid, {});
  session.update((d) => { d.budgets.groceries = 5000; });
  assert.equal(held.budgets.groceries, 5000);
  session.lock();
});

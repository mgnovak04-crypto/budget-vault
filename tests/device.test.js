import { test, assert } from './harness.js';
import { createDeviceStore } from '../app/js/device.js';

const record = (userId, pending = null) => ({
  userId, row: { version: 3, ciphertext: 'abc' }, pending, savedAt: '2026-12-13T12:00:00.000Z',
});

test('the device copy keeps the latest record for each person', async () => {
  const store = createDeviceStore({ indexedDB: null });
  await store.put(record('u1'));
  await store.put(record('u1', 'pending-1'));
  await store.put(record('u2'));
  assert.equal((await store.get('u1')).pending, 'pending-1');
  assert.equal((await store.get('u2')).pending, null);
  await store.delete('u1');
  assert.equal(await store.get('u1'), null);
  assert.equal((await store.get('u2')).row.version, 3);
});

test('without IndexedDB the device copy lasts for this visit only', async () => {
  const store = createDeviceStore({ indexedDB: null });
  assert.equal(await store.put(record('u1', 'p')), false);
  assert.equal((await store.get('u1')).pending, 'p');
  const blocked = createDeviceStore({ indexedDB: { open() { throw new Error('blocked'); } } });
  assert.equal(await blocked.put(record('u1', 'q')), false);
  assert.equal((await blocked.get('u1')).pending, 'q');
});

test('the device copy is still there on the next visit', async () => {
  if (!globalThis.indexedDB) return; // Node has no IndexedDB
  const userId = `test-${Date.now()}`;
  assert.equal(await createDeviceStore().put(record(userId, 'p')), true);
  const nextVisit = createDeviceStore();
  assert.equal((await nextVisit.get(userId))?.pending, 'p');
  await nextVisit.delete(userId);
  assert.equal(await createDeviceStore().get(userId), null);
});

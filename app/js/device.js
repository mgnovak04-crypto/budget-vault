// This device's copy of a vault: the last row read from or saved to the server, plus
// changes that haven't been uploaded yet. Both are ciphertext, encrypted with the
// vault key exactly like the server's copy - nothing readable and no key is stored.
// IndexedDB keeps it between visits; where that isn't available, it is kept in memory
// for this visit only.
//
// Record: { userId, row, pending, savedAt }
//   row     - the vault row as the server last had it (the base for `pending`)
//   pending - encrypted data with changes not yet uploaded, or null

const DB_NAME = 'budget-vault';
const STORE = 'vaults';

export function createDeviceStore({ indexedDB = globalThis.indexedDB } = {}) {
  const memory = new Map(); // newest value per user; null = deleted
  let opening = null;

  function open() {
    if (!indexedDB) return Promise.resolve(null);
    opening ??= new Promise((resolve) => {
      try {
        const request = indexedDB.open(DB_NAME, 1);
        request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'userId' });
        request.onsuccess = () => {
          const db = request.result;
          db.onversionchange = () => db.close();
          resolve(db);
        };
        request.onerror = () => resolve(null);
        request.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return opening;
  }

  async function run(mode, action) {
    const db = await open();
    if (!db) return { ok: false };
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE, mode);
        const request = action(tx.objectStore(STORE));
        tx.oncomplete = () => resolve({ ok: true, value: request.result });
        tx.onerror = () => resolve({ ok: false });
        tx.onabort = () => resolve({ ok: false });
      } catch {
        resolve({ ok: false });
      }
    });
  }

  return {
    async get(userId) {
      if (memory.has(userId)) return memory.get(userId);
      const { ok, value } = await run('readonly', (store) => store.get(userId));
      return ok && value ? value : null;
    },

    /** Resolves true when the record was written to IndexedDB (kept between visits). */
    async put(record) {
      memory.set(record.userId, record);
      return (await run('readwrite', (store) => store.put(record))).ok;
    },

    async delete(userId) {
      memory.set(userId, null);
      await run('readwrite', (store) => store.delete(userId));
    },
  };
}

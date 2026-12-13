// Holds the unlocked vault in memory and saves every change - encrypted in the
// browser first - back to Supabase. Saves are debounced, serialized, retried on
// network errors, and use optimistic versioning so two devices can't silently
// overwrite each other.

import { encryptData, decryptData } from './crypto.js';
import { normalizeData } from './store.js';

export function createVaultSession({ client, userId, vaultKey, row, data, onStatus, dirty: startDirty = false }) {
  let key = vaultKey;
  let version = row.version;
  let currentRow = row;
  let current = data;
  let dirty = startDirty;
  let conflict = false;
  let timer = null;
  let inflight = null;

  const status = (state, error) => onStatus?.(state, error);

  function schedule(delay = 700) {
    clearTimeout(timer);
    timer = setTimeout(() => { save().catch(() => {}); }, delay);
  }

  async function save() {
    clearTimeout(timer);
    timer = null;
    while (inflight) {
      try { await inflight; } catch { /* handled by the first caller */ }
    }
    if (!dirty || conflict || !key) return;
    dirty = false;
    status('saving');
    inflight = (async () => {
      const ciphertext = await encryptData(key, current, userId);
      const updated = await client.vaults.update(version, { ciphertext });
      version = updated.version;
      currentRow = updated;
    })();
    try {
      await inflight;
      if (dirty) {
        status('pending');
        schedule();
      } else status('saved');
    } catch (err) {
      dirty = true;
      if (err.code === 'version_conflict') {
        conflict = true;
        status('conflict', err);
      } else {
        status('error', err);
        schedule(10_000);
      }
      throw err;
    } finally {
      inflight = null;
    }
  }

  if (dirty) schedule(0);

  return {
    get data() { return current; },
    get row() { return currentRow; },
    get hasUnsaved() { return dirty || Boolean(inflight); },
    get hasConflict() { return conflict; },

    update(mutator) {
      if (!key) return;
      mutator(current);
      dirty = true;
      status('pending');
      schedule();
    },

    replaceData(next) {
      current = normalizeData(next);
      dirty = true;
      status('pending');
      schedule(0);
    },

    /** Saves now. Resolves when saved; rejects if it couldn't be. */
    flush: () => save(),

    async reloadLatest() {
      const latest = await client.vaults.get();
      if (!latest) throw new Error('Your vault was deleted on another device.');
      current = normalizeData(await decryptData(key, latest.ciphertext, userId));
      version = latest.version;
      currentRow = latest;
      dirty = false;
      conflict = false;
      status('saved');
    },

    async overwriteWithMine() {
      const latest = await client.vaults.get();
      if (!latest) throw new Error('Your vault was deleted on another device.');
      version = latest.version;
      conflict = false;
      dirty = true;
      await save();
    },

    /** Saves new key-wrapping material (password or recovery key changes). */
    async updateKeys(patch, newKey) {
      if (dirty) await save();
      if (conflict) throw new Error('Resolve the sync conflict first, then try again.');
      const updated = await client.vaults.update(version, patch);
      version = updated.version;
      currentRow = updated;
      if (newKey) key = newKey;
    },

    /** Encrypts unsaved changes so they survive locking without keeping the key. */
    async sealPending() {
      if (!dirty || !key) return null;
      return encryptData(key, current, userId);
    },

    lock() {
      clearTimeout(timer);
      key = null;
      current = null;
    },
  };
}

// Holds the unlocked vault in memory and keeps it in step with the server and with
// this device's copy:
//  - every change is encrypted here, written to this device, then uploaded;
//  - a save that finds a newer copy from another device merges the two and retries,
//    so changes made on both devices are kept (see merge.js);
//  - sync() checks cheaply for a newer copy and merges it in;
//  - when there's no connection, changes wait on this device and are retried.
// Saves and syncs run one at a time.

import { encryptData, decryptData } from './crypto.js';
import { normalizeData } from './store.js';
import { mergeData, restoreDroppedFields, sameData } from './merge.js';

const SAVE_DELAY = 700;
const RETRY_DELAY = 10_000;
const MAX_ROUNDS = 5;

// Thrown when the session was locked while a save or check was running; nothing to report.
class ClosedError extends Error {
  constructor() {
    super('This vault is locked.');
    this.name = 'ClosedError';
  }
}

export class VaultGoneError extends Error {
  constructor(reason) {
    super(reason === 'deleted'
      ? 'Your vault was deleted on another device.'
      : 'Your vault was replaced on another device.');
    this.name = 'VaultGoneError';
    this.reason = reason;
  }
}

/**
 * Decrypts a vault row for unlocking and folds in changes this device hadn't
 * uploaded yet (`record` from the device copy), merged with anything saved since.
 * Returns { synced, data, dirty }: the server's data, the data to show, and whether
 * the two differ (so the difference still has to be saved).
 */
export async function openVaultData({ vaultKey, userId, row, record }) {
  const raw = await decryptData(vaultKey, row.ciphertext, userId);
  const synced = normalizeData(raw);
  let data = normalizeData(synced);
  let dirty = false;
  if (record?.pending) {
    try {
      const base = record.row?.ciphertext === row.ciphertext
        ? synced
        : normalizeData(await decryptData(vaultKey, record.row.ciphertext, userId));
      const mine = normalizeData(await decryptData(vaultKey, record.pending, userId));
      // Fields an older version left out are kept (and saved again: `dirty`).
      data = normalizeData(mergeData(base, mine, normalizeData(restoreDroppedFields(mine, raw))));
      dirty = !sameData(data, synced);
    } catch {
      // Written for a vault that has since been replaced, so it can't be read any more.
    }
  }
  return { synced, data, dirty };
}

/**
 * onStatus(state, info): state is 'pending', 'saving', 'saved', 'offline' or 'error';
 *   info.kept = the unsaved changes are stored on this device (they survive closing
 *   the app), info.unsaved = there are changes not uploaded yet, info.cameBack = this
 *   save uploaded changes made while offline.
 * onRemoteChange(): newer data from another device was merged in.
 * onGone(reason): 'deleted' or 'replaced' on another device; this session stops.
 * isBusy(): true while the user is in the middle of editing; newer data then waits.
 */
export function createVaultSession({
  client, userId, vaultKey, row, synced, data, dirty: startDirty = false,
  device = null, keepCopy = false, onStatus, onRemoteChange, onGone, isBusy = () => false,
}) {
  let key = vaultKey;
  let currentRow = row;
  let base = synced ?? normalizeData(data); // the data as saved in currentRow
  let current = data;
  let dirty = startDirty;
  let saving = false;
  let gone = false;
  let offline = false;
  let kept = false;
  let changes = 0; // counts edits, so an unchanged retry can reuse its encryption
  let sealed = null; // { changes, snapshot, ciphertext } of the last attempt
  let timer = null;
  let queue = Promise.resolve();

  const status = (state, info = {}) => onStatus?.(state, { unsaved: dirty, kept, ...info });

  function exclusive(task) {
    const run = queue.then(task);
    queue = run.catch(() => {});
    return run;
  }

  function schedule(delay = SAVE_DELAY) {
    clearTimeout(timer);
    timer = setTimeout(() => { exclusive(doSave).catch(() => {}); }, delay);
  }

  // A new edit: not on this device or the server yet. While offline it keeps showing
  // as offline (not yet kept) until the save attempt writes it to this device.
  function changed(delay) {
    changes += 1;
    dirty = true;
    kept = false;
    status(offline ? 'offline' : 'pending');
    schedule(delay);
  }

  async function keepOnDevice(pending) {
    if (!device) return false;
    if (!pending && !keepCopy) {
      await device.delete(userId);
      return false;
    }
    return device.put({ userId, row: currentRow, pending, savedAt: new Date().toISOString() });
  }

  function stillOpen() {
    if (!key || gone) throw new ClosedError();
  }

  function stop(reason) {
    gone = true;
    clearTimeout(timer);
    onGone?.(reason);
    throw new VaultGoneError(reason);
  }

  // Merges a newer copy, saved by another device, into this one.
  async function absorb(latest) {
    stillOpen();
    if (!latest) stop('deleted');
    let raw;
    try {
      raw = await decryptData(key, latest.ciphertext, userId);
    } catch {
      stillOpen(); // locked meanwhile, which says nothing about the vault
      stop('replaced');
    }
    stillOpen();
    const theirs = normalizeData(raw);
    const before = current;
    // Fields an older version on the other device left out are kept here, and since
    // the result then differs from what the server holds (`dirty`), saved back.
    const merged = normalizeData(mergeData(base, before, normalizeData(restoreDroppedFields(before, raw))));
    currentRow = latest;
    base = theirs;
    current = merged;
    changes += 1;
    dirty = !sameData(merged, theirs);
    if (!dirty) {
      kept = false;
      await keepOnDevice(null);
    }
    if (!sameData(before, merged)) onRemoteChange?.();
  }

  async function doSave() {
    clearTimeout(timer);
    timer = null;
    if (!dirty || !key || gone) return;
    saving = true;
    status('saving');
    try {
      for (let round = 1; ; round += 1) {
        dirty = false;
        if (sealed?.changes !== changes) {
          const snapshot = structuredClone(current);
          const ciphertext = await encryptData(key, snapshot, userId);
          stillOpen();
          sealed = { changes, snapshot, ciphertext };
          kept = await keepOnDevice(ciphertext);
          stillOpen();
        }
        try {
          currentRow = await client.vaults.update(currentRow, { ciphertext: sealed.ciphertext });
          stillOpen();
          base = sealed.snapshot;
          break;
        } catch (err) {
          if (err instanceof ClosedError) throw err;
          dirty = true;
          if (err.code !== 'version_conflict' || round >= MAX_ROUNDS) throw err;
          await absorb(await client.vaults.get());
          if (!dirty) break;
        }
      }
    } catch (err) {
      if (!(err instanceof VaultGoneError || err instanceof ClosedError)) {
        dirty = true;
        offline = err.code === 'network';
        status(offline ? 'offline' : 'error', { error: err });
        schedule(RETRY_DELAY);
      }
      throw err;
    } finally {
      saving = false;
    }
    const cameBack = offline;
    offline = false;
    if (dirty) {
      status('pending');
      schedule();
      return;
    }
    kept = false;
    await keepOnDevice(null);
    status(dirty ? 'pending' : 'saved', { cameBack });
  }

  async function doSync() {
    if (!key || gone) return false;
    let merged = false;
    try {
      const head = await client.vaults.peek();
      stillOpen();
      if (offline && !dirty) {
        offline = false;
        status('saved');
      }
      const newer = !head || head.version !== currentRow.version || head.updated_at !== currentRow.updated_at;
      if (newer && !isBusy()) {
        await absorb(head ? await client.vaults.get() : null);
        merged = true;
      }
    } catch (err) {
      if (err.code === 'network' && key && !gone) {
        offline = true;
        status('offline', { error: err });
      }
      throw err;
    }
    if (dirty) await doSave();
    return merged;
  }

  async function doUpdateKeys(patch, newKey) {
    stillOpen();
    await doSave();
    for (let round = 1; ; round += 1) {
      try {
        currentRow = await client.vaults.update(currentRow, patch);
        stillOpen();
        break;
      } catch (err) {
        if (err instanceof ClosedError || err.code !== 'version_conflict' || round >= 2) throw err;
        await absorb(await client.vaults.get());
        await doSave();
      }
    }
    if (newKey) key = newKey;
    if (!dirty) await keepOnDevice(null);
  }

  if (dirty) schedule(0);
  else keepOnDevice(null).catch(() => {});

  return {
    get data() { return current; },
    get row() { return currentRow; },
    get hasUnsaved() { return dirty || saving; },
    /** Unsaved changes that aren't yet written to this device either (closing now loses them). */
    get unsavedAtRisk() { return (dirty || saving) && !kept; },

    update(mutator) {
      if (!key || gone) return;
      mutator(current);
      // Every record then has every field, exactly as it will after saving and
      // reopening, wherever in the app it was created (about 8 ms for 20,000
      // transactions). The object itself stays the same, so a page that keeps it
      // (and skips redrawing) still reads the new values.
      const normalized = normalizeData(current);
      for (const k of Object.keys(current)) if (!(k in normalized)) delete current[k];
      Object.assign(current, normalized);
      changed(SAVE_DELAY);
    },

    replaceData(next) {
      if (!key || gone) return;
      current = normalizeData(next);
      changed(0);
    },

    /** Saves now. Resolves when saved; rejects if it couldn't be. */
    flush: () => exclusive(doSave),

    /** Checks for a newer copy from another device; resolves true if one was merged in. */
    sync: () => exclusive(doSync),

    /** Saves new key-wrapping material (password or recovery key changes). */
    updateKeys: (patch, newKey) => exclusive(() => doUpdateKeys(patch, newKey)),

    /** Removes this device's copy (signing out, deleting the account). */
    forget: () => device?.delete(userId),

    lock() {
      clearTimeout(timer);
      key = null;
      current = null;
      base = null;
      sealed = null;
    },
  };
}

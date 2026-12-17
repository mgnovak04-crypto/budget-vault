// Combines changes made on two devices. `base` is the copy both devices last agreed
// on (the one last saved or downloaded here), `mine` is this device's copy and
// `theirs` is a newer copy another device saved. This runs on the device because the
// server only ever holds encrypted data.
//
//  - Something changed on only one device keeps that change.
//  - Lists of records (with an id, or a month for net-worth snapshots) merge record by
//    record, so additions from both devices are kept.
//  - A record deleted on one device but edited on the other is kept, with the edit.
//  - The same value changed on both devices: the copy being saved now ("mine") wins.
//  - Debt balances keep the effect of every payment recorded on either device.
// The result is plain data: run it through normalizeData() before use.

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Deep equality for decrypted data. Key order is ignored; a missing key equals undefined. */
export function sameData(a, b) {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
    return Number.isNaN(a) && Number.isNaN(b);
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) if (!sameData(a[i], b[i])) return false;
    return true;
  }
  for (const key of Object.keys(a)) if (!sameData(a[key], b[key])) return false;
  for (const key of Object.keys(b)) if (!(key in a) && b[key] !== undefined) return false;
  return true;
}

export function mergeData(base, mine, theirs) {
  return mergeValue(base, mine, theirs, []);
}

/**
 * An older version of the app - still open on another device after an update - leaves
 * out the fields it doesn't know (like an income's payday) when it saves. This puts
 * them back from this device's copy, record by record, before merging. The app always
 * writes every field it knows, so a field missing from a record can only have been
 * left out by an older version, never deleted on purpose.
 */
export function restoreDroppedFields(mine, theirs) {
  if (!isObject(mine) || !isObject(theirs)) return theirs;
  const out = { ...theirs };
  for (const [key, list] of Object.entries(theirs)) {
    if (Array.isArray(list) && Array.isArray(mine[key])) out[key] = restoreRecords(mine[key], list);
  }
  // A version from before income types files all income as "income": keep the type
  // this device gave it. (Only a save without the income types list is that old.)
  if (!('incomeCategories' in theirs) && Array.isArray(mine.incomeCategories) && Array.isArray(out.transactions) && Array.isArray(mine.transactions)) {
    const types = new Map(mine.transactions.filter((t) => isObject(t) && t.type === 'income').map((t) => [t.id, t.categoryId]));
    out.transactions = out.transactions.map((t) => (isObject(t) && t.type === 'income' && t.categoryId === 'income' && types.has(t.id)
      ? { ...t, categoryId: types.get(t.id) } : t));
  }
  // Whole sections (like carry-over) and settings it doesn't know yet.
  for (const [key, value] of Object.entries(mine)) {
    if (key !== '__proto__' && !(key in theirs)) out[key] = value;
  }
  if (isObject(mine.settings) && isObject(theirs.settings)) {
    out.settings = { ...theirs.settings };
    for (const [key, value] of Object.entries(mine.settings)) {
      if (key === '__proto__') continue;
      if (!(key in theirs.settings)) out.settings[key] = value;
      else if (isObject(value) && isObject(theirs.settings[key])) {
        const section = { ...theirs.settings[key] };
        for (const [k, v] of Object.entries(value)) if (k !== '__proto__' && !(k in section)) section[k] = v;
        out.settings[key] = section;
      }
    }
  }
  return out;
}

function restoreRecords(mine, theirs) {
  const hasId = (item) => isObject(item) && typeof item.id === 'string';
  if (!theirs.every(hasId)) return theirs;
  const byId = new Map(mine.filter(hasId).map((item) => [item.id, item]));
  return theirs.map((record) => {
    const own = byId.get(record.id);
    if (!own) return record;
    const out = { ...record };
    for (const [key, value] of Object.entries(own)) {
      if (key === '__proto__') continue;
      if (!(key in record)) out[key] = value;
      else if (Array.isArray(value) && Array.isArray(record[key])) out[key] = restoreRecords(value, record[key]);
    }
    return out;
  });
}

function mergeValue(base, mine, theirs, path) {
  if (sameData(mine, theirs)) return mine;
  if (sameData(mine, base)) return theirs;
  if (sameData(theirs, base)) return mine;
  // Both devices changed this, differently.
  if (mine === undefined) return theirs; // deleted here, edited there: keep the edit
  if (theirs === undefined) return mine; // deleted there, edited here: keep the edit
  if (isObject(mine) && isObject(theirs)) {
    const merged = mergeObject(isObject(base) ? base : {}, mine, theirs, path);
    if (path.length === 2 && path[0] === 'debts' && isObject(base)) {
      merged.balance = mergeDebtBalance(base, mine, theirs);
    }
    return merged;
  }
  if (Array.isArray(mine) && Array.isArray(theirs)) {
    const key = recordKey(base, mine, theirs);
    if (key) return mergeList(Array.isArray(base) ? base : [], mine, theirs, key, path);
  }
  return mine;
}

function mergeObject(base, mine, theirs, path) {
  const out = {};
  for (const key of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
    if (key === '__proto__') continue;
    const value = mergeValue(base[key], mine[key], theirs[key], [...path, key]);
    if (value !== undefined) out[key] = value;
  }
  return out;
}

// Lists whose items all carry an id (or a month) merge item by item; any other list
// (like the 12 monthly amounts of a plan) is a single value.
function recordKey(...lists) {
  for (const key of ['id', 'month']) {
    const keyed = lists.every((list) => !Array.isArray(list)
      || list.every((item) => isObject(item) && typeof item[key] === 'string'));
    if (keyed) return key;
  }
  return null;
}

// Keeps the other device's order, then adds records that exist only here.
function mergeList(base, mine, theirs, key, path) {
  const index = (list) => new Map(list.map((item) => [item[key], item]));
  const b = index(base);
  const m = index(mine);
  const t = index(theirs);
  const out = [];
  const seen = new Set();
  for (const item of [...theirs, ...mine]) {
    const k = item[key];
    if (seen.has(k)) continue;
    seen.add(k);
    const value = mergeValue(b.get(k), m.get(k), t.get(k), [...path, k]);
    if (value !== undefined) out.push(value);
  }
  return out;
}

// ---------- Debt balances ----------
// Recording a payment lists it on the debt and takes it off the balance; removing it
// adds it back. "Update balance" sets the number directly.

function paymentsById(debt) {
  const list = Array.isArray(debt?.payments) ? debt.payments : [];
  return new Map(list.map((p) => [p.id, Number(p.amount) || 0]));
}

// How much a copy's balance moved because of payments it added or removed.
function paymentEffect(base, side) {
  const before = paymentsById(base);
  const after = paymentsById(side);
  let effect = 0;
  for (const [id, amount] of after) if (!before.has(id)) effect -= amount;
  for (const [id, amount] of before) if (!after.has(id)) effect += amount;
  return effect;
}

// Payments `side` added or removed that `other` doesn't already reflect, so a save
// that is sent twice never takes the same payment off twice.
function unseenEffect(base, side, other) {
  const before = paymentsById(base);
  const after = paymentsById(side);
  const there = paymentsById(other);
  let effect = 0;
  for (const [id, amount] of after) if (!before.has(id) && !there.has(id)) effect -= amount;
  for (const [id, amount] of before) if (!after.has(id) && there.has(id)) effect += amount;
  return effect;
}

function changedOnlyByPayments(base, side) {
  return side.balance === Math.max(0, base.balance + paymentEffect(base, side));
}

function mergeDebtBalance(base, mine, theirs) {
  if (mine.balance === base.balance) return theirs.balance;
  if (theirs.balance === base.balance || theirs.balance === mine.balance) return mine.balance;
  if (changedOnlyByPayments(base, mine)) return Math.max(0, theirs.balance + unseenEffect(base, mine, theirs));
  if (changedOnlyByPayments(base, theirs)) return Math.max(0, mine.balance + unseenEffect(base, theirs, mine));
  return mine.balance; // typed in on both devices: the copy being saved wins
}

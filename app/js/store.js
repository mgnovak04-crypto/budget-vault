// The shape of a user's (decrypted) budget data, plus validation. Everything that
// comes out of decryption or a backup file goes through normalizeData(), so the
// rest of the app can trust types and ranges. All money is integer cents.

import { FREQUENCIES, FORECAST_METHODS } from './finance.js';
import { CURRENCY_CODES, NUMBER_STYLES } from './format.js';
import { sameData } from './merge.js';

export const SCHEMA_VERSION = 1;
export const AUTO_LOCK_CHOICES = [5, 15, 30, 60];
export const DEBT_KINDS = {
  credit_card: 'Credit card',
  student_loan: 'Student loan',
  auto: 'Auto loan',
  personal: 'Personal loan',
  medical: 'Medical debt',
  mortgage: 'Mortgage',
  other: 'Other debt',
};

export const DEFAULT_CATEGORIES = [
  ['housing', 'Housing', 'need'],
  ['utilities', 'Utilities', 'need'],
  ['groceries', 'Groceries', 'need'],
  ['transportation', 'Transportation', 'need'],
  ['insurance', 'Insurance', 'need'],
  ['health', 'Health & medical', 'need'],
  ['phone', 'Phone & internet', 'need'],
  ['childcare', 'Kids & childcare', 'need'],
  ['pets', 'Pets', 'need'],
  ['education', 'Education', 'need'],
  ['fees', 'Fees & interest', 'need'],
  ['dining', 'Dining out', 'want'],
  ['shopping', 'Shopping', 'want'],
  ['entertainment', 'Entertainment', 'want'],
  ['subscriptions', 'Subscriptions', 'want'],
  ['personal', 'Personal care', 'want'],
  ['travel', 'Travel', 'want'],
  ['gifts', 'Gifts & donations', 'want'],
  ['other', 'Other', 'want'],
].map(([id, name, kind]) => ({ id, name, kind }));

// Kinds of one-off income. Their ids start with "in-" so they never clash with a
// spending category; "income" (Other income) is the fallback and always exists.
export const DEFAULT_INCOME_CATEGORIES = [
  ['in-vipps', 'Vipps'],
  ['in-birthday', 'Birthday money'],
  ['in-gift', 'Gift money'],
  ['in-side', 'Side jobs'],
  ['in-sold', 'Sold items'],
  ['in-tax', 'Tax refund'],
  ['income', 'Other income'],
].map(([id, name]) => ({ id, name }));

export function uid() {
  const bytes = new Uint8Array(9);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 14);
}

export function createEmptyData(now = new Date()) {
  return {
    schema: SCHEMA_VERSION,
    createdAt: now.toISOString(),
    settings: {
      currency: 'USD',
      locale: 'auto',
      autoLockMinutes: 15,
      payoff: { strategy: 'avalanche', extra: 0, order: [] },
      forecast: { method: 'seasonal', inflationPct: 3, raisePct: 0 },
    },
    categories: DEFAULT_CATEGORIES.map((c) => ({ ...c })),
    incomeCategories: DEFAULT_INCOME_CATEGORIES.map((c) => ({ ...c })),
    transactions: [],
    incomes: [],
    bills: [],
    debts: [],
    budgets: {},
    rollover: {}, // category id -> the month carry-over started ("YYYY-MM")
    goals: [],
    plans: {},
    events: [],
    assets: [],
    netWorthHistory: [],
    // Devices that get bill reminders, each with the key its reminders are encrypted with.
    reminderDevices: [],
  };
}

export const ASSET_KINDS = {
  cash: 'Bank account',
  savings: 'Savings account',
  investment: 'Investments & funds',
  retirement: 'Pension / retirement',
  property: 'Home or property',
  vehicle: 'Vehicle',
  other: 'Other',
};

// ---------- validation helpers ----------

const ISO_DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

function text(value, max = 120) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}
function cents(value, { min = -1e13, max = 1e13 } = {}) {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : 0;
}
function intIn(value, min, max, fallback) {
  const n = Math.round(Number(value));
  return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
}
function oneOf(value, allowed, fallback) {
  return allowed.includes(value) ? value : fallback;
}
function percentIn(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n >= -50 && n <= 100 ? Math.round(n * 10) / 10 : fallback;
}
function id(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(value) ? value : uid();
}
function isoDate(value) {
  return typeof value === 'string' && ISO_DATE.test(value) ? value : null;
}
function arrayOf(value, mapper, limit = 100_000) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const item of value.slice(0, limit)) {
    if (item && typeof item === 'object') {
      const mapped = mapper(item);
      if (mapped) out.push(mapped);
    }
  }
  return out;
}
function payArrivals(value) {
  if (!Array.isArray(value)) return [];
  const byDue = new Map();
  for (const a of value.slice(-100)) {
    const due = isoDate(a?.due);
    const date = isoDate(a?.date);
    if (!due || !date || Math.abs(Date.parse(date) - Date.parse(due)) > 31 * 86_400_000) continue;
    byDue.set(due, { due, date });
  }
  return [...byDue.values()].sort((a, b) => a.due.localeCompare(b.due)).slice(-36);
}

/**
 * Bank-statement texts learned for a bill, debt or goal (see csv.js merchantKey), so
 * the next import recognizes a payment whose text doesn't contain its name.
 */
function aliases(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const item of value.slice(0, 50)) {
    const alias = typeof item === 'string' ? item.toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 60) : '';
    if (alias && !out.includes(alias)) out.push(alias);
  }
  return out.slice(-10);
}
function dedupeIds(list) {
  const seen = new Set();
  for (const item of list) {
    while (seen.has(item.id)) item.id = uid();
    seen.add(item.id);
  }
  return list;
}

const FREQ = Object.keys(FREQUENCIES);

/** Validates and repairs data from decryption, older versions or backup files. */
export function normalizeData(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const data = createEmptyData();
  if (typeof src.createdAt === 'string') data.createdAt = src.createdAt.slice(0, 40);

  const settings = src.settings && typeof src.settings === 'object' ? src.settings : {};
  data.settings.currency = oneOf(settings.currency, CURRENCY_CODES, 'USD');
  data.settings.locale = oneOf(settings.locale, NUMBER_STYLES.map(([code]) => code), 'auto');
  data.settings.autoLockMinutes = oneOf(Number(settings.autoLockMinutes), AUTO_LOCK_CHOICES, 15);
  const payoff = settings.payoff && typeof settings.payoff === 'object' ? settings.payoff : {};
  data.settings.payoff = {
    strategy: oneOf(payoff.strategy, ['avalanche', 'snowball', 'custom'], 'avalanche'),
    extra: cents(payoff.extra, { min: 0 }),
    // Your own payoff order (debt ids, first is paid first), for the "custom" strategy.
    order: Array.isArray(payoff.order)
      ? [...new Set(payoff.order.filter((x) => typeof x === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(x)))].slice(0, 200)
      : [],
  };
  const forecast = settings.forecast && typeof settings.forecast === 'object' ? settings.forecast : {};
  data.settings.forecast = {
    method: oneOf(forecast.method, Object.keys(FORECAST_METHODS), 'seasonal'),
    inflationPct: percentIn(forecast.inflationPct, 3),
    raisePct: percentIn(forecast.raisePct, 0),
  };

  // Categories: keep user edits, always keep an "other" fallback.
  if (Array.isArray(src.categories) && src.categories.length) {
    const cats = [];
    const seen = new Set();
    for (const c of src.categories.slice(0, 200)) {
      if (!c || typeof c !== 'object') continue;
      const cid = typeof c.id === 'string' && /^[a-z0-9_-]{1,40}$/i.test(c.id) ? c.id : null;
      if (!cid || seen.has(cid) || cid === 'income') continue;
      seen.add(cid);
      cats.push({ id: cid, name: text(c.name, 40) || cid, kind: oneOf(c.kind, ['need', 'want'], 'want') });
    }
    if (!seen.has('other')) cats.push({ id: 'other', name: 'Other', kind: 'want' });
    data.categories = cats;
  }
  const catIds = new Set(data.categories.map((c) => c.id));
  const cat = (value) => (catIds.has(value) ? value : 'other');

  // Income types: keep user edits, never share an id with a spending category, always
  // keep "Other income". Data from before income types gets the defaults.
  if (Array.isArray(src.incomeCategories) && src.incomeCategories.length) {
    const kinds = [];
    const seen = new Set();
    for (const c of src.incomeCategories.slice(0, 200)) {
      if (!c || typeof c !== 'object') continue;
      const cid = typeof c.id === 'string' && /^[a-z0-9_-]{1,40}$/i.test(c.id) ? c.id : null;
      if (!cid || seen.has(cid) || catIds.has(cid)) continue;
      seen.add(cid);
      kinds.push({ id: cid, name: text(c.name, 40) || cid });
    }
    if (!seen.has('income')) kinds.push({ id: 'income', name: 'Other income' });
    data.incomeCategories = kinds;
  }
  const incomeIds = new Set(data.incomeCategories.map((c) => c.id));
  const incomeCat = (value) => (incomeIds.has(value) ? value : 'income');

  data.transactions = dedupeIds(arrayOf(src.transactions, (t) => {
    const date = isoDate(t.date);
    if (!date) return null;
    const type = oneOf(t.type, ['expense', 'income'], 'expense');
    const record = {
      id: id(t.id),
      date,
      type,
      amount: cents(t.amount),
      categoryId: type === 'income' ? incomeCat(t.categoryId) : cat(t.categoryId),
      note: text(t.note, 140),
    };
    // The parts of one purchase split across categories share a splitId.
    if (type === 'expense' && typeof t.splitId === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(t.splitId)) record.splitId = t.splitId;
    return record;
  }));

  // payDay (1-31, 0 = not set) places monthly and twice-a-month pay; payDate is any
  // past or coming payday for the other frequencies. payEarly: a payday that falls on
  // a weekend is paid the Friday before.
  data.incomes = dedupeIds(arrayOf(src.incomes, (i) => ({
    id: id(i.id),
    name: text(i.name, 60) || 'Income',
    amount: cents(i.amount, { min: 0 }),
    frequency: oneOf(i.frequency, FREQ, 'monthly'),
    payDay: intIn(i.payDay, 0, 31, 0),
    payDate: isoDate(i.payDate) || '',
    payEarly: i.payEarly !== false,
    // Days pay actually arrived: { due: the scheduled payday it stands for, date }. Pay
    // that comes early starts the pay period on the day it came.
    arrivals: payArrivals(i.arrivals),
    // The first payday on this schedule (after a change of job or payday): scheduled
    // paydays before it are ignored, and recorded arrivals stand on their own.
    since: isoDate(i.since) || '',
    aliases: aliases(i.aliases),
  }), 200));

  data.bills = dedupeIds(arrayOf(src.bills, (b) => {
    const paid = {};
    if (b.paid && typeof b.paid === 'object') {
      for (const [k, v] of Object.entries(b.paid)) if (MONTH.test(k) && v === true) paid[k] = true;
    }
    // When and how much was paid, one record per month marked paid. A month marked
    // paid without one (marked by an older version) counts as paid on its due date.
    const payments = new Map();
    for (const p of Array.isArray(b.payments) ? b.payments.slice(0, 1200) : []) {
      if (!p || typeof p !== 'object' || typeof p.month !== 'string' || !paid[p.month]) continue;
      const date = isoDate(p.date);
      if (date) payments.set(p.month, { month: p.month, date, amount: cents(p.amount, { min: 0 }) });
    }
    return {
      id: id(b.id),
      name: text(b.name, 60) || 'Bill',
      amount: cents(b.amount, { min: 0 }),
      frequency: oneOf(b.frequency, FREQ, 'monthly'),
      dueDay: intIn(b.dueDay, 1, 31, 1),
      dueMonth: intIn(b.dueMonth, 1, 12, 1),
      categoryId: cat(b.categoryId),
      autopay: b.autopay === true,
      paid,
      payments: [...payments.values()],
      aliases: aliases(b.aliases),
    };
  }, 500));

  data.debts = dedupeIds(arrayOf(src.debts, (d) => {
    const balance = cents(d.balance, { min: 0 });
    return {
      id: id(d.id),
      name: text(d.name, 60) || 'Debt',
      kind: oneOf(d.kind, Object.keys(DEBT_KINDS), 'other'),
      balance,
      startBalance: Math.max(balance, cents(d.startBalance, { min: 0 })),
      apr: Math.min(100, Math.max(0, Math.round(Number(d.apr) * 100) / 100 || 0)),
      minPayment: cents(d.minPayment, { min: 0 }),
      dueDay: intIn(d.dueDay, 1, 31, 1),
      payments: dedupeIds(arrayOf(d.payments, (p) => {
        const date = isoDate(p.date);
        return date ? { id: id(p.id), date, amount: cents(p.amount, { min: 0 }), note: text(p.note, 100) } : null;
      }, 5000)),
      aliases: aliases(d.aliases),
    };
  }, 200));

  data.goals = dedupeIds(arrayOf(src.goals, (g) => ({
    id: id(g.id),
    name: text(g.name, 60) || 'Goal',
    kind: oneOf(g.kind, ['emergency', 'savings'], 'savings'),
    target: cents(g.target, { min: 0 }),
    targetDate: typeof g.targetDate === 'string' && MONTH.test(g.targetDate) ? g.targetDate : '',
    monthly: cents(g.monthly, { min: 0 }),
    contributions: dedupeIds(arrayOf(g.contributions, (c) => {
      const date = isoDate(c.date);
      return date ? { id: id(c.id), date, amount: cents(c.amount) } : null;
    }, 5000)),
    aliases: aliases(g.aliases),
  }), 100));

  if (src.budgets && typeof src.budgets === 'object') {
    for (const [k, v] of Object.entries(src.budgets)) {
      if (catIds.has(k)) {
        const amount = cents(v, { min: 0 });
        if (amount > 0) data.budgets[k] = amount;
      }
    }
  }

  if (src.rollover && typeof src.rollover === 'object') {
    for (const [k, v] of Object.entries(src.rollover)) {
      if (data.budgets[k] && typeof v === 'string' && MONTH.test(v)) data.rollover[k] = v;
    }
  }

  if (src.plans && typeof src.plans === 'object') {
    for (const [year, plan] of Object.entries(src.plans)) {
      if (!/^\d{4}$/.test(year) || !plan || typeof plan !== 'object') continue;
      const categories = {};
      if (plan.categories && typeof plan.categories === 'object') {
        for (const [k, v] of Object.entries(plan.categories)) {
          if (catIds.has(k)) categories[k] = cents(v, { min: 0 });
        }
      }
      const monthly = {};
      if (plan.monthly && typeof plan.monthly === 'object') {
        for (const [k, v] of Object.entries(plan.monthly)) {
          if (catIds.has(k) && Array.isArray(v) && v.length === 12) monthly[k] = v.map((x) => cents(x, { min: 0 }));
        }
      }
      const overrides = {};
      if (plan.overrides && typeof plan.overrides === 'object') {
        for (const [k, v] of Object.entries(plan.overrides)) {
          if (catIds.has(k)) overrides[k] = cents(v, { min: 0 });
        }
      }
      const twelve = (list) => (Array.isArray(list) && list.length === 12 ? list.map((v) => cents(v)) : []);
      data.plans[year] = {
        year: Number(year),
        method: oneOf(plan.method, Object.keys(FORECAST_METHODS), 'seasonal'),
        inflationPct: percentIn(plan.inflationPct, 0),
        raisePct: percentIn(plan.raisePct, 0),
        salary: cents(plan.salary, { min: 0 }),
        income: twelve(plan.income),
        leftover: twelve(plan.leftover),
        categories,
        monthly,
        overrides,
        createdAt: text(plan.createdAt, 40),
      };
    }
  }

  data.events = dedupeIds(arrayOf(src.events, (e) => {
    const type = oneOf(e.type, ['expense', 'income'], 'expense');
    return {
      id: id(e.id),
      name: text(e.name, 60) || (type === 'income' ? 'Extra income' : 'Trip'),
      type,
      month: intIn(e.month, 1, 12, 1),
      anchor: e.anchor === 'easter' ? 'easter' : null,
      year: e.year === null || e.year === undefined ? null : intIn(e.year, 2000, 2200, null),
      amount: cents(e.amount, { min: 0 }),
      categoryId: type === 'income' ? 'income' : cat(e.categoryId),
    };
  }, 500));

  data.assets = dedupeIds(arrayOf(src.assets, (a) => ({
    id: id(a.id),
    name: text(a.name, 60) || 'Account',
    kind: oneOf(a.kind, Object.keys(ASSET_KINDS), 'other'),
    value: cents(a.value),
  }), 200));

  const history = new Map();
  for (const point of Array.isArray(src.netWorthHistory) ? src.netWorthHistory.slice(-600) : []) {
    if (point && typeof point.month === 'string' && MONTH.test(point.month)) {
      history.set(point.month, { month: point.month, assets: cents(point.assets), debts: cents(point.debts, { min: 0 }) });
    }
  }
  data.netWorthHistory = [...history.values()].sort((a, b) => a.month.localeCompare(b.month));

  data.reminderDevices = arrayOf(src.reminderDevices, (d) => {
    const deviceId = typeof d.id === 'string' && /^[0-9a-f-]{36}$/i.test(d.id) ? d.id.toLowerCase() : null;
    const key = typeof d.key === 'string' && /^[A-Za-z0-9_-]{43}$/.test(d.key) ? d.key : null;
    if (!deviceId || !key) return null;
    return { id: deviceId, key, name: text(d.name, 40) || 'Device', added: isoDate(d.added) || '' };
  }, 10).filter((d, i, all) => all.findIndex((x) => x.id === d.id) === i);

  data.schema = SCHEMA_VERSION;
  return data;
}

// ---------- small accessors ----------

/** The name of a spending category or an income type. */
export function categoryName(data, categoryId) {
  const found = data.categories.find((c) => c.id === categoryId) || data.incomeCategories?.find((c) => c.id === categoryId);
  if (found) return found.name;
  return categoryId === 'income' ? 'Other income' : 'Other';
}

export function categoryOptions(data) {
  return data.categories.map((c) => [c.id, c.name]);
}

export function incomeCategoryOptions(data) {
  return (data.incomeCategories || []).map((c) => [c.id, c.name]);
}

/** Every id a new spending category or income type must not take. */
export function usedCategoryIds(data) {
  return new Set([...data.categories.map((c) => c.id), ...(data.incomeCategories || []).map((c) => c.id)]);
}

export function slugify(name, existing, prefix = '') {
  const base = prefix + (name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'category');
  let slug = base;
  let n = 2;
  while (existing.has(slug) || slug === 'income') slug = `${base}-${n++}`;
  return slug;
}

/**
 * Saves an edit dialog's record on top of the record as it is now. `before` is the
 * record when the dialog opened and `after` what the dialog saves: only the fields the
 * user changed are written, so anything merged in from another device meanwhile (a
 * payment, a ticked-off bill) is kept. With no `live` record - a new one, or one deleted
 * on the other device meanwhile - `after` is used whole.
 */
export function applyEdits(live, before, after) {
  if (!live) return after;
  const result = { ...live };
  for (const [key, value] of Object.entries(after)) {
    if (!before || !sameData(value, before[key])) result[key] = value;
  }
  return result;
}

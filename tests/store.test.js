import { test, assert } from './harness.js';
import {
  createEmptyData, normalizeData, slugify, uid, DEFAULT_CATEGORIES, DEFAULT_INCOME_CATEGORIES, applyEdits, categoryName, incomeCategoryOptions,
} from '../app/js/store.js';

test('empty data has every section', () => {
  const data = createEmptyData();
  for (const key of ['settings', 'categories', 'transactions', 'incomes', 'bills', 'debts', 'budgets', 'goals', 'plans']) {
    assert.ok(key in data, key);
  }
  assert.equal(data.categories.length, DEFAULT_CATEGORIES.length);
  assert.ok(data.categories.some((c) => c.id === 'other'));
});

test('garbage input becomes valid empty data', () => {
  for (const junk of [null, undefined, 42, 'text', [], { transactions: 'nope', debts: [null, 5] }]) {
    const data = normalizeData(junk);
    assert.equal(data.transactions.length, 0);
    assert.equal(data.debts.length, 0);
    assert.equal(data.settings.currency, 'USD');
  }
});

test('normalization repairs and validates records', () => {
  const data = normalizeData({
    settings: { currency: 'EUR', autoLockMinutes: 9999, payoff: { strategy: 'yolo', extra: -5 } },
    categories: [{ id: 'food', name: 'Food', kind: 'need' }, { id: 'food', name: 'Dupe' }, { id: 'income', name: 'Nope' }, { id: 'bad id!', name: 'x' }],
    transactions: [
      { id: 'a', date: '2026-12-01', type: 'expense', amount: 1234.4, categoryId: 'food', note: 'ok' },
      { id: 'a', date: '2026-12-02', type: 'expense', amount: 100, categoryId: 'missing', note: 'dupe id' },
      { id: 'c', date: '2026-13-40', type: 'expense', amount: 1 },
      { id: 'd', date: '2026-12-03', type: 'income', amount: 5000, categoryId: 'food' },
    ],
    debts: [{ name: 'Card', balance: 1000, apr: 250, minPayment: -3, dueDay: 99, payments: [{ date: 'x', amount: 1 }] }],
    budgets: { food: 30000, missing: 100, other: -5 },
    bills: [{ name: 'Rent', amount: 150000, frequency: 'fortnightly', dueDay: 0, paid: { '2026-12': true, nonsense: true } }],
  });
  assert.equal(data.settings.currency, 'EUR');
  assert.equal(data.settings.autoLockMinutes, 15);
  assert.deepEqual(data.settings.payoff, { strategy: 'avalanche', extra: 0, order: [] });
  assert.deepEqual(data.categories.map((c) => c.id), ['food', 'other']);
  assert.equal(data.transactions.length, 3);
  assert.equal(data.transactions[0].amount, 1234);
  assert.equal(data.transactions[1].categoryId, 'other');
  assert.ok(data.transactions[0].id !== data.transactions[1].id, 'duplicate ids are replaced');
  assert.equal(data.transactions[2].categoryId, 'income');
  assert.equal(data.debts[0].apr, 100);
  assert.equal(data.debts[0].minPayment, 0);
  assert.equal(data.debts[0].dueDay, 1);
  assert.equal(data.debts[0].startBalance, 1000);
  assert.equal(data.debts[0].payments.length, 0);
  assert.deepEqual(data.budgets, { food: 30000 });
  assert.equal(data.bills[0].frequency, 'monthly');
  assert.deepEqual(data.bills[0].paid, { '2026-12': true });
});

test('normalization is stable on already-valid data', () => {
  const data = createEmptyData();
  data.transactions.push({ id: 'x1', date: '2026-12-01', type: 'expense', amount: 500, categoryId: 'groceries', note: 'milk' });
  const once = normalizeData(JSON.parse(JSON.stringify(data)));
  const twice = normalizeData(JSON.parse(JSON.stringify(once)));
  assert.deepEqual(twice, once);
});

test('category slugs are unique and never "income"', () => {
  const existing = new Set(['groceries', 'travel']);
  assert.equal(slugify('Travel', existing), 'travel-2');
  assert.equal(slugify('Income', new Set()), 'income-2');
  assert.equal(slugify('Kids & School!', existing), 'kids-school');
});

test('ids are random and url-safe', () => {
  const ids = new Set(Array.from({ length: 500 }, () => uid()));
  assert.equal(ids.size, 500);
  for (const id of ids) assert.ok(/^[a-z0-9]{10,14}$/.test(id), id);
});

test('trips, assets, net worth history and forecast settings are validated', () => {
  const data = normalizeData({
    events: [
      { name: 'Summer', type: 'expense', month: 7, year: null, amount: 2000000, categoryId: 'travel' },
      { name: 'Easter', month: 99, anchor: 'easter', amount: 100 },
      { name: 'Holiday pay', type: 'income', month: 6, year: 2027, amount: 500, categoryId: 'travel' },
    ],
    assets: [{ name: 'Fund', kind: 'crypto??', value: 12345.6 }],
    netWorthHistory: [
      { month: '2026-11', assets: 1, debts: 2 },
      { month: 'bad', assets: 1 },
      { month: '2026-11', assets: 5, debts: 6 },
      { month: '2026-10', assets: 0, debts: 0 },
    ],
    settings: { forecast: { method: 'nope', inflationPct: 500, raisePct: 4 } },
    plans: { 2027: { method: 'avg3', monthly: { groceries: Array(12).fill(100), dining: [1, 2] }, income: Array(12).fill(5), overrides: { nope: 1 } } },
  });
  assert.equal(data.events.length, 3);
  assert.equal(data.events[0].year, null);
  assert.equal(data.events[1].month, 1);
  assert.equal(data.events[1].anchor, 'easter');
  assert.equal(data.events[2].categoryId, 'income');
  assert.equal(data.events[2].year, 2027);
  assert.equal(data.assets[0].kind, 'other');
  assert.equal(data.assets[0].value, 12346);
  assert.deepEqual(data.netWorthHistory.map((p) => p.month), ['2026-10', '2026-11']);
  assert.equal(data.netWorthHistory[1].assets, 5, 'the latest point for a month wins');
  assert.deepEqual(data.settings.forecast, { method: 'seasonal', inflationPct: 3, raisePct: 4 });
  assert.equal(data.plans[2027].method, 'avg3');
  assert.deepEqual(Object.keys(data.plans[2027].monthly), ['groceries'], 'monthly plans must have 12 values');
  assert.deepEqual(data.plans[2027].overrides, {});
});

test('applyEdits keeps fields the user didn\'t touch', () => {
  const before = { id: 'd1', name: 'Card', balance: 1000000, apr: 20, payments: [] };
  // While the edit dialog was open, a payment from the other device was merged in.
  const live = { ...before, balance: 950000, payments: [{ id: 'p1', date: '2026-12-12', amount: 50000, note: '' }] };
  const after = { ...structuredClone(before), name: 'Visa card' };
  const result = applyEdits(live, before, after);
  assert.equal(result.name, 'Visa card');
  assert.equal(result.balance, 950000);
  assert.deepEqual(result.payments.map((p) => p.id), ['p1']);
  // Deleted on the other device meanwhile (or new): the edit is kept whole.
  assert.deepEqual(applyEdits(undefined, before, after), after);
});

test('paydays and bill payments are validated', () => {
  const data = normalizeData({
    incomes: [
      { id: 'a', name: 'Salary', amount: 100, frequency: 'monthly', payDay: 15 },
      { id: 'b', name: 'Old', amount: 100, frequency: 'biweekly' },
      { id: 'c', name: 'Bad', amount: 100, frequency: 'weekly', payDay: 99, payDate: '2026-02-31x', payEarly: false },
    ],
    bills: [{
      id: 'r',
      name: 'Rent',
      amount: 1000,
      paid: { '2026-11': true, '2026-12': true },
      payments: [
        { month: '2026-12', date: '2026-12-01', amount: 900 },
        { month: '2026-12', date: '2026-12-03', amount: 1000 }, // the later record for a month wins
        { month: '2026-10', date: '2026-10-01', amount: 1000 }, // that month isn't marked paid
        { month: '2026-11', date: 'never', amount: 1000 },
      ],
    }],
  });
  assert.deepEqual(data.incomes.map((i) => [i.payDay, i.payDate, i.payEarly]), [[15, '', true], [0, '', true], [0, '', false]]);
  assert.deepEqual(data.bills[0].payments, [{ month: '2026-12', date: '2026-12-03', amount: 1000 }]);
  const again = normalizeData(JSON.parse(JSON.stringify(data)));
  assert.deepEqual(again, data);
});

test('carry-over, split purchases and your own payoff order are validated', () => {
  const data = normalizeData({
    settings: { payoff: { strategy: 'custom', extra: 100, order: ['b', 'a', 'b', 'bad id!', 7] } },
    budgets: { groceries: 4000_00, dining: 1500_00 },
    rollover: { groceries: '2026-11', dining: 'soon', travel: '2026-11', nonsense: '2026-11' },
    transactions: [
      { id: 'p1', date: '2026-12-01', type: 'expense', amount: 300_00, categoryId: 'groceries', splitId: 's1' },
      { id: 'p2', date: '2026-12-01', type: 'expense', amount: 200_00, categoryId: 'shopping', splitId: 's1' },
      { id: 'p3', date: '2026-12-01', type: 'income', amount: 200_00, splitId: 's1' },
      { id: 'p4', date: '2026-12-01', type: 'expense', amount: 1, splitId: 'not valid!' },
    ],
  });
  assert.deepEqual(data.settings.payoff, { strategy: 'custom', extra: 100, order: ['b', 'a'] });
  // Only categories with a budget, and only real months.
  assert.deepEqual(data.rollover, { groceries: '2026-11' });
  assert.deepEqual(data.transactions.map((t) => t.splitId), ['s1', 's1', undefined, undefined]);
  assert.deepEqual(normalizeData(data), data, 'stable');
});

test('new data comes with income types, Other income included', () => {
  const data = createEmptyData();
  const ids = data.incomeCategories.map((c) => c.id);
  assert.ok(ids.includes('in-vipps'));
  assert.ok(ids.includes('in-birthday'));
  assert.ok(ids.includes('in-gift'));
  assert.ok(ids.includes('income'));
  assert.equal(categoryName(data, 'in-vipps'), 'Vipps');
  assert.equal(categoryName(data, 'income'), 'Other income');
});

test('older data without income types gets the defaults; income keeps a valid type', () => {
  const data = normalizeData({
    transactions: [
      { id: 'a', date: '2026-12-01', type: 'income', amount: 500, categoryId: 'income' },
      { id: 'b', date: '2026-12-02', type: 'income', amount: 300, categoryId: 'in-vipps' },
      { id: 'c', date: '2026-12-03', type: 'income', amount: 200, categoryId: 'groceries' },
    ],
  });
  assert.deepEqual(data.incomeCategories.map((c) => c.id), DEFAULT_INCOME_CATEGORIES.map((c) => c.id));
  assert.deepEqual(data.transactions.map((t) => t.categoryId), ['income', 'in-vipps', 'income']);
});

test('income types: user edits kept, bad ids dropped, clashes with spending categories dropped, Other income always there', () => {
  const data = normalizeData({
    categories: [{ id: 'food', name: 'Food', kind: 'need' }],
    incomeCategories: [
      { id: 'in-bonus', name: 'Work bonus' }, { id: 'in-bonus', name: 'Dupe' }, { id: 'bad id!', name: 'x' },
      { id: 'food', name: 'Clash' }, { id: 'in-vipps', name: '' },
    ],
    transactions: [{ id: 'a', date: '2026-12-01', type: 'income', amount: 500, categoryId: 'in-bonus' }],
  });
  assert.deepEqual(data.incomeCategories.map((c) => c.id), ['in-bonus', 'in-vipps', 'income']);
  assert.equal(data.incomeCategories[1].name, 'in-vipps');
  assert.equal(data.transactions[0].categoryId, 'in-bonus');
  assert.equal(categoryName(data, 'in-bonus'), 'Work bonus');
  assert.deepEqual(incomeCategoryOptions(data).map(([id]) => id), ['in-bonus', 'in-vipps', 'income']);
});

test('slugify can prefix income type ids and avoids ids in use', () => {
  assert.equal(slugify('Birthday money', new Set(), 'in-'), 'in-birthday-money');
  assert.equal(slugify('Vipps', new Set(['in-vipps']), 'in-'), 'in-vipps-2');
  assert.equal(slugify('Rent', new Set(['rent'])), 'rent-2');
});

test('incomes keep the days pay arrived, a schedule start and learned bank texts; junk is dropped', () => {
  const data = normalizeData({
    incomes: [{
      id: 'pay', name: 'NRC', amount: 32000_00, frequency: 'monthly', payDay: 15,
      arrivals: [
        { due: '2026-12-15', date: '2026-12-14' }, { due: '2026-12-15', date: '2026-12-13' }, // same payday: the last wins
        { due: '2026-11-15', date: 'nope' }, { due: '2026-10-15', date: '2027-03-01' }, // bad date, too far apart
      ],
      since: '2027-02-20',
      aliases: ['NRC  LØNN', 'nrc lønn'],
    }],
  });
  const income = data.incomes[0];
  assert.deepEqual(income.arrivals, [{ due: '2026-12-15', date: '2026-12-13' }]);
  assert.equal(income.since, '2027-02-20');
  assert.deepEqual(income.aliases, ['nrc lønn']);
  assert.deepEqual(normalizeData({ incomes: [{ id: 'x', name: 'Old', amount: 100 }] }).incomes[0].arrivals, []);
});

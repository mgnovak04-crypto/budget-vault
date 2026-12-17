import { test, assert } from './harness.js';
import { mergeData, restoreDroppedFields, sameData } from '../app/js/merge.js';
import { createEmptyData, normalizeData } from '../app/js/store.js';

// The copy both devices last agreed on.
function base() {
  const d = createEmptyData(new Date('2026-12-01T12:00:00Z'));
  d.settings.currency = 'NOK';
  d.transactions = [
    { id: 't1', date: '2026-12-01', type: 'expense', amount: 10000, categoryId: 'groceries', note: 'Rema' },
    { id: 't2', date: '2026-12-02', type: 'expense', amount: 5000, categoryId: 'dining', note: 'Pizza' },
  ];
  d.debts = [{ id: 'd1', name: 'Card', kind: 'credit_card', balance: 1000000, startBalance: 1000000, apr: 20, minPayment: 50000, dueDay: 15, payments: [] }];
  d.bills = [{ id: 'b1', name: 'Rent', amount: 1200000, frequency: 'monthly', dueDay: 1, dueMonth: 1, categoryId: 'housing', autopay: true, paid: {} }];
  d.budgets = { groceries: 400000 };
  d.netWorthHistory = [{ month: '2026-10', assets: 100, debts: 50 }];
  return normalizeData(d);
}
const copy = (x) => JSON.parse(JSON.stringify(x));
const ids = (list) => list.map((x) => x.id).sort();
const tx = (id, amount, categoryId = 'groceries') => ({ id, date: '2026-12-10', type: 'expense', amount, categoryId, note: '' });
const byId = (list, id) => list.find((x) => x.id === id);
// Records a payment the way the app does: it is listed and comes off the balance.
function pay(data, paymentId, amount) {
  const debt = data.debts[0];
  debt.payments.push({ id: paymentId, date: '2026-12-10', amount, note: '' });
  debt.balance = Math.max(0, debt.balance - amount);
}

test('sameData ignores key order and treats a missing key as undefined', () => {
  assert.ok(sameData({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 }));
  assert.ok(sameData({ a: 1 }, { a: 1, b: undefined }));
  assert.ok(!sameData([1, 2], [2, 1]));
  assert.ok(!sameData({ a: { b: 1 } }, { a: { b: 2 } }));
  assert.ok(!sameData(null, {}));
});

test('when only one device changed something, its change is kept', () => {
  const b = base();
  const mine = copy(b);
  mine.transactions[0].amount = 12000;
  assert.equal(byId(mergeData(b, mine, copy(b)).transactions, 't1').amount, 12000);
  const theirs = copy(b);
  theirs.transactions[1].note = 'Pizza night';
  assert.equal(byId(mergeData(b, copy(b), theirs).transactions, 't2').note, 'Pizza night');
});

test('transactions added on both devices are both kept', () => {
  const b = base();
  const mine = copy(b);
  mine.transactions.push(tx('t3', 4500));
  const theirs = copy(b);
  theirs.transactions.push(tx('t4', 2000), tx('t5', 300));
  assert.deepEqual(ids(mergeData(b, mine, theirs).transactions), ['t1', 't2', 't3', 't4', 't5']);
});

test('different fields of one record changed on each device are combined', () => {
  const b = base();
  const mine = copy(b);
  mine.transactions[0].amount = 11000;
  const theirs = copy(b);
  theirs.transactions[0].note = 'Rema 1000';
  const t1 = byId(mergeData(b, mine, theirs).transactions, 't1');
  assert.equal(t1.amount, 11000);
  assert.equal(t1.note, 'Rema 1000');
});

test('the same field changed on both devices keeps the change being saved here', () => {
  const b = base();
  const mine = copy(b);
  mine.transactions[0].amount = 11000;
  const theirs = copy(b);
  theirs.transactions[0].amount = 9000;
  assert.equal(byId(mergeData(b, mine, theirs).transactions, 't1').amount, 11000);
});

test('a record deleted on one device but edited on the other is kept', () => {
  const b = base();
  const mine = copy(b);
  mine.transactions = mine.transactions.filter((t) => t.id !== 't2');
  const theirs = copy(b);
  theirs.transactions[1].note = 'Pizza night';
  assert.equal(byId(mergeData(b, mine, theirs).transactions, 't2')?.note, 'Pizza night');

  const mine2 = copy(b);
  mine2.transactions[1].amount = 6000;
  const theirs2 = copy(b);
  theirs2.transactions = theirs2.transactions.filter((t) => t.id !== 't2');
  assert.equal(byId(mergeData(b, mine2, theirs2).transactions, 't2')?.amount, 6000);
});

test('a record deleted on one device and untouched on the other is removed', () => {
  const b = base();
  const mine = copy(b);
  mine.transactions = mine.transactions.filter((t) => t.id !== 't1');
  const theirs = copy(b);
  theirs.transactions.push(tx('t9', 100));
  theirs.transactions = theirs.transactions.filter((t) => t.id !== 't2');
  assert.deepEqual(ids(mergeData(b, mine, theirs).transactions), ['t9']);
});

test('budgets, paid bills and settings merge entry by entry', () => {
  const b = base();
  const mine = copy(b);
  mine.budgets.dining = 150000;
  mine.bills[0].paid['2026-12'] = true;
  mine.settings.autoLockMinutes = 30;
  const theirs = copy(b);
  theirs.budgets.groceries = 450000;
  theirs.bills[0].paid['2026-11'] = true;
  theirs.settings.currency = 'EUR';
  const merged = mergeData(b, mine, theirs);
  assert.deepEqual(merged.budgets, { groceries: 450000, dining: 150000 });
  assert.deepEqual(merged.bills[0].paid, { '2026-11': true, '2026-12': true });
  assert.equal(merged.settings.autoLockMinutes, 30);
  assert.equal(merged.settings.currency, 'EUR');
});

test('net worth snapshots merge by month', () => {
  const b = base();
  const mine = copy(b);
  mine.netWorthHistory.push({ month: '2026-11', assets: 110, debts: 40 });
  const theirs = copy(b);
  theirs.netWorthHistory[0].assets = 120;
  theirs.netWorthHistory.push({ month: '2026-12', assets: 130, debts: 30 });
  const merged = normalizeData(mergeData(b, mine, theirs)).netWorthHistory;
  assert.deepEqual(merged, [
    { month: '2026-10', assets: 120, debts: 50 },
    { month: '2026-11', assets: 110, debts: 40 },
    { month: '2026-12', assets: 130, debts: 30 },
  ]);
});

test('debt payments recorded on both devices both count', () => {
  const b = base();
  const mine = copy(b);
  pay(mine, 'p1', 100000);
  const theirs = copy(b);
  pay(theirs, 'p2', 50000);
  const debt = mergeData(b, mine, theirs).debts[0];
  assert.equal(debt.balance, 850000);
  assert.deepEqual(ids(debt.payments), ['p1', 'p2']);
});

test('replayed debt payments are not double-counted', () => {
  // This device's save of p1 reached the server but the reply was lost; the other
  // device then added p2. Saving p1 again must not take it off twice.
  const b = base();
  const mine = copy(b);
  pay(mine, 'p1', 100000);
  const theirs = copy(mine);
  pay(theirs, 'p2', 50000);
  const debt = mergeData(b, mine, theirs).debts[0];
  assert.equal(debt.balance, 850000);
  assert.deepEqual(ids(debt.payments), ['p1', 'p2']);
});

test('a balance typed in on one device still gets the other device\'s new payments', () => {
  const b = base();
  const mine = copy(b);
  mine.debts[0].balance = 1200000; // from a statement, with interest added
  const theirs = copy(b);
  pay(theirs, 'p2', 50000);
  assert.equal(mergeData(b, mine, theirs).debts[0].balance, 1150000);

  const mine2 = copy(b);
  pay(mine2, 'p1', 100000);
  const theirs2 = copy(b);
  theirs2.debts[0].balance = 1200000;
  assert.equal(mergeData(b, mine2, theirs2).debts[0].balance, 1100000);
});

test('balances typed in on both devices keep the one being saved here', () => {
  const b = base();
  const mine = copy(b);
  mine.debts[0].balance = 1200000;
  const theirs = copy(b);
  theirs.debts[0].balance = 1100000;
  assert.equal(mergeData(b, mine, theirs).debts[0].balance, 1200000);
});

test('merged data is already valid', () => {
  const b = base();
  const mine = copy(b);
  mine.transactions.push(tx('t3', 4500));
  mine.budgets.dining = 150000;
  pay(mine, 'p1', 100000);
  const theirs = copy(b);
  theirs.transactions[0].note = 'Rema 1000';
  theirs.bills[0].paid['2026-11'] = true;
  pay(theirs, 'p2', 50000);
  const merged = mergeData(b, mine, theirs);
  assert.deepEqual(normalizeData(merged), merged);
});

test('a purchase in a category deleted on the other device moves to Other', () => {
  const b = base();
  const mine = copy(b);
  mine.transactions.push(tx('t3', 4500, 'dining'));
  const theirs = copy(b);
  theirs.categories = theirs.categories.filter((c) => c.id !== 'dining');
  theirs.transactions[1].categoryId = 'other';
  const merged = normalizeData(mergeData(b, mine, theirs));
  assert.equal(byId(merged.transactions, 't3').categoryId, 'other');
  assert.ok(!merged.categories.some((c) => c.id === 'dining'));
});

test('merging 20,000 transactions takes well under a second', () => {
  const big = base();
  for (let i = 0; i < 20000; i += 1) big.transactions.push(tx(`x${i}`, i + 1));
  const b = normalizeData(big);
  const mine = copy(b);
  mine.transactions[5].amount = 1;
  mine.transactions.push(tx('new-here', 10));
  const theirs = copy(b);
  theirs.transactions[7].note = 'edited there';
  theirs.transactions.push(tx('new-there', 20));
  const started = Date.now();
  const merged = mergeData(b, mine, theirs);
  const elapsed = Date.now() - started;
  assert.equal(merged.transactions.length, 20004);
  assert.ok(elapsed < 1000, `took ${elapsed} ms`);
});

test('a save from an older version keeps fields it did not know about', () => {
  const b = base();
  b.incomes = [{ id: 'i1', name: 'Salary', amount: 3200000, frequency: 'monthly', payDay: 15, payDate: '', payEarly: true }];
  b.bills[0].paid = { '2026-12': true };
  b.bills[0].payments = [{ month: '2026-12', date: '2026-12-02', amount: 1210000 }];
  const synced = normalizeData(b);
  // The older version drops payDay, payDate, payEarly and the bill's payments, then
  // saves a change of its own.
  const old = copy(synced);
  for (const income of old.incomes) { delete income.payDay; delete income.payDate; delete income.payEarly; }
  delete old.bills[0].payments;
  old.incomes[0].amount = 3300000;
  old.transactions.push(tx('t9', 700));

  const theirs = normalizeData(restoreDroppedFields(synced, old));
  const merged = normalizeData(mergeData(synced, synced, theirs));
  assert.equal(merged.incomes[0].payDay, 15, 'payday kept');
  assert.equal(merged.incomes[0].amount, 3300000, 'their change kept');
  assert.deepEqual(merged.bills[0].payments, [{ month: '2026-12', date: '2026-12-02', amount: 1210000 }]);
  assert.ok(merged.transactions.some((t) => t.id === 't9'));
  assert.ok(!sameData(merged, normalizeData(old)), 'differs from the server copy, so it is saved back');
});

test('unticking a bill on an older version removes its payment record too', () => {
  const b = base();
  b.bills[0].paid = { '2026-12': true };
  b.bills[0].payments = [{ month: '2026-12', date: '2026-12-02', amount: 1200000 }];
  const synced = normalizeData(b);
  const old = copy(synced);
  delete old.bills[0].payments;
  old.bills[0].paid = {};
  const merged = normalizeData(mergeData(synced, synced, normalizeData(restoreDroppedFields(synced, old))));
  assert.deepEqual(merged.bills[0].paid, {});
  assert.deepEqual(merged.bills[0].payments, []);
});

test('restoring dropped fields leaves deliberate changes and new records alone', () => {
  const mine = { incomes: [{ id: 'a', payDay: 15, amount: 1 }], budgets: { groceries: 5 } };
  const theirs = { incomes: [{ id: 'a', payDay: 0, amount: 2 }, { id: 'b', amount: 3 }], budgets: {} };
  assert.deepEqual(restoreDroppedFields(mine, theirs), theirs);
});

test('a save from an older version keeps carry-over and your payoff order', () => {
  const b = base();
  b.budgets = { groceries: 4000_00 };
  b.rollover = { groceries: '2026-11' };
  b.settings = { ...createEmptyData().settings, payoff: { strategy: 'custom', extra: 0, order: ['x', 'y'] } };
  const synced = normalizeData(b);
  const old = copy(synced);
  delete old.rollover;
  delete old.settings.payoff.order;
  old.settings.payoff.strategy = 'snowball'; // an older version can't show "custom"
  old.transactions.push(tx('t9', 700));
  const merged = normalizeData(mergeData(synced, synced, normalizeData(restoreDroppedFields(synced, old))));
  assert.deepEqual(merged.rollover, { groceries: '2026-11' });
  assert.deepEqual(merged.settings.payoff.order, ['x', 'y']);
  assert.ok(merged.transactions.some((t) => t.id === 't9'));
});

test('a save from a version before income types keeps each income\'s type', () => {
  const synced = normalizeData({
    transactions: [
      { id: 'v', date: '2026-12-01', type: 'income', amount: 25000, categoryId: 'in-vipps', note: 'Kari' },
      { id: 'o', date: '2026-12-02', type: 'income', amount: 1000, categoryId: 'income', note: '' },
      { id: 'e', date: '2026-12-03', type: 'expense', amount: 500, categoryId: 'groceries', note: '' },
    ],
  });
  // The older version knows no income types: every income is "income", and the list is missing.
  const old = structuredClone(synced);
  delete old.incomeCategories;
  for (const t of old.transactions) if (t.type === 'income') t.categoryId = 'income';
  old.transactions.push({ id: 'n', date: '2026-12-04', type: 'income', amount: 700, categoryId: 'income', note: 'new on old phone' });
  const theirs = normalizeData(restoreDroppedFields(synced, old));
  assert.deepEqual(theirs.transactions.map((t) => t.categoryId), ['in-vipps', 'income', 'groceries', 'income']);
  assert.ok(theirs.incomeCategories.some((c) => c.id === 'in-vipps'));
  // A save from the new version may change a type on purpose.
  const changed = structuredClone(synced);
  changed.transactions[0].categoryId = 'income';
  assert.equal(restoreDroppedFields(synced, changed).transactions[0].categoryId, 'income');
});

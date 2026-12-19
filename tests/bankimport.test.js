import { test, assert } from './harness.js';
import {
  buildImport, applyImport, undoImport, retarget, importChoices, choiceOf, billMonthFor, namesMatch, bankTextKey,
} from '../app/js/bankimport.js';
import { createEmptyData, normalizeData } from '../app/js/store.js';

// A Norwegian-style bank account export: date, text, amount (negative = money out).
const MAPPING = { hasHeader: false, date: 0, description: 1, amount: 2, debit: -1, credit: -1, dateFormat: 'DMY', signMode: 'negative-is-spending' };
let counter = 0;
const makeId = () => `n${(counter += 1)}`;

function budget() {
  const data = createEmptyData();
  data.incomes.push({ id: 'pay', name: 'Salary', amount: 32000_00, frequency: 'monthly', payDay: 15 });
  data.bills.push(
    { id: 'rent', name: 'Rent', amount: 12000_00, frequency: 'monthly', dueDay: 1, categoryId: 'housing' },
    { id: 'power', name: 'Fjordkraft', amount: 1500_00, frequency: 'monthly', dueDay: 20, categoryId: 'utilities' },
  );
  data.debts.push({ id: 'visa', name: 'Visa card', kind: 'credit_card', balance: 20000_00, apr: 22.9, minPayment: 1500_00, dueDay: 10 });
  data.goals.push({ id: 'buffer', name: 'Buffer', kind: 'emergency', target: 50000_00, monthly: 1000_00 });
  return normalizeData(data);
}
const find = (proposals, text) => proposals.find((p) => p.note.includes(text));

test('names match whole words, not parts of other words', () => {
  assert.ok(namesMatch('Netflix', 'NETFLIX.COM 1234'));
  assert.ok(namesMatch('Spotify', 'SPOTIFYAB STOCKHOLM'));
  assert.ok(namesMatch('Fjordkraft', 'Fjordkraft AS strøm'));
  assert.ok(namesMatch('husleie oslo', 'HUSLEIE OSLO EIENDOM DES'));
  assert.ok(!namesMatch('Rent', 'CURRENT ACCOUNT FEE'));
  assert.ok(!namesMatch('Car insurance', 'CAR WASH'));
  assert.equal(bankTextKey('HUSLEIE 12/26 Oslo Eiendom AS ref 99'), 'husleie oslo eiendom as');
});

test('a bill payment is for the month whose due date is nearest', () => {
  const rent = budget().bills[0];
  assert.equal(billMonthFor(rent, '2026-11-30'), '2026-12');
  assert.equal(billMonthFor(rent, '2026-12-02'), '2026-12');
  assert.equal(billMonthFor(rent, '2026-12-14'), '2026-12');
  assert.equal(billMonthFor(rent, '2026-12-20'), '2027-01');
});

test('statement rows become spending, bill payments, debt payments and savings', () => {
  const data = budget();
  const rows = [
    ['01.12.2026', 'REMA 1000 GRUNERLOKKA', '-345,50'],
    ['30.11.2026', 'HUSLEIE OSLO EIENDOM', '-12000,00'], // rent, by amount
    ['19.12.2026', 'Fjordkraft AS', '-1623,40'], // by name, a different amount
    ['10.12.2026', 'VISA BETALING', '-1500,00'], // the only card: a payment to it
    ['15.12.2026', 'LØNN ACME AS', '32000,00'], // regular pay
    ['16.12.2026', 'Overføring til Buffer', '-1000,00'], // savings goal
    ['17.12.2026', 'Overføring egne kontoer', '-500,00'], // a plain transfer
  ];
  const p = buildImport(rows, MAPPING, data);
  assert.equal(find(p, 'REMA').action, 'expense');
  assert.equal(find(p, 'REMA').categoryId, 'groceries');
  assert.deepEqual([find(p, 'HUSLEIE').action, find(p, 'HUSLEIE').targetId, find(p, 'HUSLEIE').month, find(p, 'HUSLEIE').include], ['bill', 'rent', '2026-12', true]);
  assert.ok(/Marks Rent paid for December 2026 \(same amount\)/.test(find(p, 'HUSLEIE').reason));
  assert.deepEqual([find(p, 'Fjordkraft').action, find(p, 'Fjordkraft').month], ['bill', '2026-12']);
  assert.deepEqual([find(p, 'VISA').action, find(p, 'VISA').targetId], ['debt', 'visa']);
  // Regular pay on payday records the day it came (it isn't counted as income again).
  assert.deepEqual([find(p, 'LØNN').action, find(p, 'LØNN').targetId, find(p, 'LØNN').due], ['pay', 'pay', '2026-12-15']);
  assert.deepEqual([find(p, 'Buffer').action, find(p, 'Buffer').targetId, find(p, 'Buffer').include], ['saving', 'buffer', true]);
  assert.equal(find(p, 'egne kontoer').include, false);

  const receipt = applyImport(data, p, makeId);
  assert.deepEqual(receipt.counts, { expense: 1, income: 0, bill: 2, debt: 1, saving: 1, pay: 1 });
  assert.equal(data.transactions.length, 1, 'only the spending becomes a transaction');
  assert.deepEqual(data.bills[0].paid, { '2026-12': true });
  assert.deepEqual(data.bills[0].payments, [{ month: '2026-12', date: '2026-11-30', amount: 12000_00 }]);
  assert.deepEqual(data.bills[1].payments, [{ month: '2026-12', date: '2026-12-19', amount: 1623_40 }]);
  assert.equal(data.debts[0].balance, 18500_00);
  assert.equal(data.debts[0].payments.length, 1);
  assert.equal(data.goals[0].contributions[0].amount, 1000_00);
  // Matched by amount and by "the only card": the bank's text is remembered for next time.
  assert.deepEqual(data.bills[0].aliases, ['husleie oslo eiendom']);
  assert.deepEqual(data.debts[0].aliases, ['visa betaling']);
  assert.deepEqual(data.bills[1].aliases, [], 'already matched by name');

  // Importing the same file again proposes nothing new.
  const again = buildImport(rows, MAPPING, normalizeData(data));
  assert.deepEqual(again.filter((x) => x.include).map((x) => x.note), [], again.map((x) => `${x.note}: ${x.reason}`).join('; '));

  undoImport(data, receipt);
  const clean = budget();
  assert.deepEqual(data.transactions, clean.transactions);
  assert.deepEqual(data.bills.map((b) => [b.paid, b.payments]), clean.bills.map((b) => [b.paid, b.payments]));
  assert.equal(data.debts[0].balance, 20000_00);
  assert.deepEqual(data.goals[0].contributions, []);
});

test('a learned bank text matches next time, even at a new amount', () => {
  const data = budget();
  data.bills[0].aliases = ['husleie oslo eiendom'];
  const [p] = buildImport([['01.01.2027', 'HUSLEIE OSLO EIENDOM JAN', '-12500,00']], MAPPING, data);
  assert.deepEqual([p.action, p.targetId, p.month, p.matchedBy], ['bill', 'rent', '2027-01', 'alias']);
});

test('the bank\'s date and amount replace a quick "Mark paid", but not an exact repeat', () => {
  const data = budget();
  data.bills[1].paid = { '2026-12': true };
  data.bills[1].payments = [{ month: '2026-12', date: '2026-12-14', amount: 1500_00 }];
  const [p] = buildImport([['19.12.2026', 'Fjordkraft AS', '-1623,40']], MAPPING, data);
  assert.equal(p.include, true);
  assert.ok(/already marked paid|is marked paid/.test(p.reason), p.reason);
  const receipt = applyImport(data, [p], makeId);
  assert.deepEqual(data.bills[1].payments, [{ month: '2026-12', date: '2026-12-19', amount: 1623_40 }]);
  undoImport(data, receipt);
  assert.deepEqual(data.bills[1].payments, [{ month: '2026-12', date: '2026-12-14', amount: 1500_00 }], 'undo restores the earlier record');
  assert.deepEqual(data.bills[1].paid, { '2026-12': true });

  data.bills[1].payments = [{ month: '2026-12', date: '2026-12-18', amount: 1623_40 }];
  const [repeat] = buildImport([['19.12.2026', 'Fjordkraft AS', '-1623,40']], MAPPING, data);
  assert.equal(repeat.include, false);
});

test('choosing what a row is, by hand, also teaches the next import', () => {
  const data = budget();
  const [p] = buildImport([['05.12.2026', 'SIO BOLIG', '-4200,00']], MAPPING, data);
  assert.equal(p.action, 'expense');
  const choices = importChoices(p, data).map(([value]) => value);
  assert.deepEqual(choices, ['expense', 'bill:rent', 'bill:power', 'debt:visa', 'saving:buffer']);
  retarget(p, 'bill:rent', data);
  assert.deepEqual([choiceOf(p), p.month, p.include, p.matchedBy], ['bill:rent', '2026-12', true, 'user']);
  applyImport(data, [p], makeId);
  assert.deepEqual(data.bills[0].aliases, ['sio bolig']);
  retarget(p, 'expense', data);
  assert.deepEqual([p.action, p.targetId, p.month], ['expense', null, null]);
  // Incoming money can only be income, taken from savings, or your pay arriving.
  const [inflow] = buildImport([['05.12.2026', 'Gave fra mormor', '500,00']], MAPPING, data);
  assert.deepEqual(importChoices(inflow, data).map(([value]) => value), ['income', 'saving:buffer', 'pay:pay']);
});

test('two payments of a twice-a-month bill in one import add up', () => {
  const data = budget();
  data.bills.push(normalizeData({ bills: [{ id: 'gym', name: 'SATS', amount: 300_00, frequency: 'semimonthly', dueDay: 1, categoryId: 'personal' }] }).bills[0]);
  const p = buildImport([['01.12.2026', 'SATS NORGE', '-300,00'], ['16.12.2026', 'SATS NORGE', '-300,00']], MAPPING, data);
  assert.deepEqual(p.map((x) => [x.action, x.targetId, x.month]), [['bill', 'gym', '2026-12'], ['bill', 'gym', '2026-12']]);
  applyImport(data, p, makeId);
  const gym = data.bills.find((b) => b.id === 'gym');
  assert.deepEqual(gym.payments, [{ month: '2026-12', date: '2026-12-16', amount: 600_00 }]);
});

test('a purchase split across categories still counts as already imported', () => {
  const data = budget();
  data.transactions.push(
    { id: 's-a', date: '2026-12-01', type: 'expense', amount: 245_50, categoryId: 'groceries', note: 'REMA 1000 GRUNERLOKKA', splitId: 'sp' },
    { id: 's-b', date: '2026-12-01', type: 'expense', amount: 100_00, categoryId: 'shopping', note: 'REMA 1000 GRUNERLOKKA', splitId: 'sp' },
  );
  const p = buildImport([['01.12.2026', 'REMA 1000 GRUNERLOKKA', '-345,50']], MAPPING, normalizeData(data));
  assert.equal(p[0].include, false);
  assert.ok(/Already in your transactions/.test(p[0].reason), p[0].reason);
});

test('imported income mentioning Vipps is filed as Vipps, other income as Other income', () => {
  const data = createEmptyData();
  let n = 0;
  const income = (note) => ({ valid: true, include: true, action: 'income', type: 'income', date: '2026-12-10', amount: 25000, note, categoryId: 'other' });
  applyImport(data, [income('VIPPS*Ola Nordmann'), income('Lønn desember'), income('Fra Kari via vipps')], () => `t${n++}`);
  assert.deepEqual(data.transactions.map((t) => t.categoryId), ['in-vipps', 'income', 'in-vipps']);
  // Someone who deleted the Vipps type gets Other income.
  const other = createEmptyData();
  other.incomeCategories = other.incomeCategories.filter((c) => c.id !== 'in-vipps');
  applyImport(other, [income('VIPPS*Ola')], () => 'x');
  assert.equal(other.transactions[0].categoryId, 'income');
});

test('regular pay in a bank statement records the day it came, and can be undone', () => {
  const data = createEmptyData();
  data.incomes = [{ id: 'nrc', name: 'NRC', amount: 32000_00, frequency: 'monthly', payDay: 15, payDate: '', payEarly: true, arrivals: [], since: '', aliases: [] }];
  const rows = [
    ['2026-12-14', 'NRC LØNN DESEMBER', '32 150,00'],
    ['2026-12-16', 'Vipps*Kari', '250,00'],
  ];
  const mapping = { date: 0, description: 1, amount: 2, dateFormat: 'ymd', signMode: 'negative-is-spending', hasHeader: false };
  const proposals = buildImport(rows, mapping, data);
  assert.equal(proposals[0].action, 'pay');
  assert.equal(proposals[0].due, '2026-12-15');
  assert.ok(proposals[0].include);
  assert.ok(/came early/.test(proposals[0].reason), proposals[0].reason);
  assert.equal(proposals[1].action, 'income');
  const receipt = applyImport(data, proposals.map((p) => ({ ...p, include: p.action === 'pay' })), () => 'id');
  assert.deepEqual(data.incomes[0].arrivals, [{ due: '2026-12-15', date: '2026-12-14' }]);
  assert.equal(data.transactions.length, 0, 'pay is not added as income a second time');
  assert.equal(receipt.counts.pay, 1);
  // Importing the same statement again: already recorded.
  assert.equal(buildImport(rows, mapping, data)[0].include, false);
  undoImport(data, receipt);
  assert.deepEqual(data.incomes[0].arrivals, []);
});

test('pay from a new employer: by amount near payday, or chosen once and remembered', () => {
  const data = createEmptyData();
  data.incomes = [{ id: 'job', name: 'Salary', amount: 30000_00, frequency: 'monthly', payDay: 20, payDate: '', payEarly: true, arrivals: [], since: '', aliases: [] }];
  const mapping = { date: 0, description: 1, amount: 2, dateFormat: 'ymd', signMode: 'negative-is-spending', hasHeader: false };
  // Close to the usual amount, two days before the 20th: recognized.
  assert.equal(buildImport([['2027-01-18', 'ACME AS', '29 500,00']], mapping, data)[0].action, 'pay');
  // A different amount, so it isn't recognized: choose it once...
  const [p] = buildImport([['2027-01-19', 'NEWCO NORGE AS', '41 000,00']], mapping, data);
  assert.ok(p.action !== 'pay');
  assert.ok(importChoices(p, data).some(([value]) => value === 'pay:job'));
  retarget(p, 'pay:job', data);
  applyImport(data, [p], () => 'id');
  assert.equal(data.incomes[0].arrivals[0].date, '2027-01-19');
  // ...and the next import remembers the bank text.
  assert.equal(buildImport([['2027-02-18', 'NEWCO NORGE AS', '41 000,00']], mapping, data)[0].action, 'pay');
});

// Turns the rows of a bank or card statement into proposed entries, and applies the
// ones you keep. Besides spending and one-off income, a row can be:
//   - a bill being paid: it marks the bill paid for that month, with the bank's date
//     and amount (replacing a quicker "Mark paid" from the app);
//   - a debt payment: it is recorded on the debt and comes off its balance;
//   - money moved to (or taken from) a savings goal;
//   - your regular pay arriving: it records the day it came, so the pay period starts
//     then (pay due the 15th that comes on the 13th). It isn't added as income again.
// Rows are recognized by name, by what you chose for the same bank text before
// (learned "aliases"), or for larger bills by an exact amount. Anything that looks
// like a duplicate, a transfer between your own accounts, or your regular pay is
// proposed but left unticked, so nothing is counted twice.
// Pure functions over the data model (no DOM); tested in tests/bankimport.test.js.

import { parseMoney, monthLabel, dateLabel } from './format.js';
import { parseDate, merchantKey, guessCategory, categoryHistory } from './csv.js';
import {
  addMonths, billDueDate, billPayment, daysBetween, monthOf, hasPaySchedule, paydayDueFor, recordPayArrival,
} from './finance.js';

const TRANSFER = /transfer|xfer|zelle to|payment thank you|autopay payment|online payment|credit card payment|card payment|overf[øo]r|överför|egne kontoer/;
const CARD_PAYMENT = /visa|mastercard|master card|kredittkort|credit card|card payment|amex|american express/;
const SAVINGS = /spar|saving|buffer/;
const NEAR_DAYS = 3; // a payment within this many days, at the same amount, is the same payment

/** The words of a text, lowercased letters only (æ, ø and å included). */
function words(text) {
  return String(text || '').toLowerCase().replace(/[^\p{L}&' ]+/gu, ' ').split(' ').filter((w) => w.length > 1);
}

/** What a bank text is remembered as: its first four words, e.g. "husleie oslo eiendom". */
export function bankTextKey(description) {
  return words(description).slice(0, 4).join(' ');
}

/** True when every word of a name appears in a statement text ("Netflix" in "NETFLIX.COM 1234"). */
export function namesMatch(name, description) {
  const n = words(name);
  const d = words(description);
  if (!n.length || !d.length) return false;
  const set = new Set(d);
  if (n.every((w) => set.has(w))) return true;
  // One longer word glued to more text, like "SPOTIFYAB" for Spotify.
  return n.length === 1 && n[0].length >= 5 && d.some((w) => w.startsWith(n[0]));
}

/** A bill, debt or goal named in the text, or one whose text you matched before. */
function findByText(list, description) {
  for (const item of list) if ((item.aliases || []).some((a) => namesMatch(a, description))) return { item, by: 'alias' };
  for (const item of list) if (namesMatch(item.name, description)) return { item, by: 'name' };
  return null;
}

/** The month a bill payment is for: the one whose due date is nearest (rent due the 1st, paid 30 Nov, is December's). */
export function billMonthFor(bill, date) {
  const key = monthOf(date);
  let best = null;
  for (const candidate of [key, addMonths(key, 1), addMonths(key, -1)]) {
    const due = billDueDate(bill, candidate);
    if (!due) continue;
    const distance = Math.abs(daysBetween(due, date));
    if (distance <= 31 && (!best || distance < best.distance)) best = { key: candidate, distance };
  }
  return best ? best.key : key;
}

function near(a, b) {
  return Math.abs(daysBetween(a, b)) <= NEAR_DAYS;
}

/** Points a proposal at a bill, debt or goal (or back at spending / income), with the reason shown. */
function aim(p, data, action, item, matchedBy) {
  p.action = action;
  p.targetId = item ? item.id : null;
  p.month = null;
  p.matchedBy = matchedBy;
  p.include = true;
  p.reason = '';
  if (action === 'bill') {
    const month = billMonthFor(item, p.date);
    const paid = billPayment(item, month);
    p.month = month;
    if (paid && !paid.assumed && paid.amount === p.amount && near(paid.date, p.date)) {
      p.include = false;
      p.reason = `${item.name} is already marked paid for ${monthLabel(month)}`;
    } else if (paid) {
      p.reason = `${item.name} is marked paid for ${monthLabel(month)}: this sets the bank's date and amount`;
    } else {
      p.reason = `Marks ${item.name} paid for ${monthLabel(month)}${matchedBy === 'amount' ? ' (same amount)' : ''}`;
    }
  } else if (action === 'debt') {
    if (item.payments.some((x) => x.amount === p.amount && near(x.date, p.date))) {
      p.include = false;
      p.reason = `Already recorded as a payment to ${item.name}`;
    } else {
      p.reason = `Records a payment to ${item.name}`;
    }
  } else if (action === 'pay') {
    const due = paydayDueFor(item, p.date);
    p.due = due;
    if (!due) {
      p.include = false;
      p.reason = `Not near a ${item.name} payday`;
    } else if ((item.arrivals || []).some((a) => a.due === due && a.date === p.date)) {
      p.include = false;
      p.reason = `Already recorded: ${item.name} pay came ${dateLabel(p.date)}`;
    } else {
      p.reason = p.date < due
        ? `${item.name} pay came early (due ${dateLabel(due)}): the pay period starts ${dateLabel(p.date)}`
        : `${item.name} pay arrived ${dateLabel(p.date)}`;
    }
  } else if (action === 'saving') {
    const signed = p.type === 'expense' ? p.amount : -p.amount;
    if (item.contributions.some((x) => x.amount === signed && near(x.date, p.date))) {
      p.include = false;
      p.reason = `Already in ${item.name}`;
    } else {
      p.reason = p.type === 'expense' ? `Adds to ${item.name}` : `Taken from ${item.name}`;
    }
  }
  return p;
}

function propose(p, data, existing) {
  const skip = (reason) => Object.assign(p, { include: false, reason });
  if (existing.has(`${p.date}|${p.amount}|${p.type}|${merchantKey(p.note)}`)) return skip('Already in your transactions');
  const lower = p.note.toLowerCase();

  // Money moved to or from a savings goal named in the text (or matched before).
  const goal = findByText(data.goals, p.note);
  if (goal && (goal.by === 'alias' || TRANSFER.test(lower) || SAVINGS.test(lower))) return aim(p, data, 'saving', goal.item, goal.by);

  if (p.type === 'expense') {
    const debts = data.debts.filter((d) => d.balance > 0);
    const debt = findByText(debts, p.note);
    if (debt) return aim(p, data, 'debt', debt.item, debt.by);
    const bill = findByText(data.bills, p.note);
    if (bill) return aim(p, data, 'bill', bill.item, bill.by);
    // "VISA PAYMENT" from your bank account, when you track exactly one card.
    const cards = debts.filter((d) => d.kind === 'credit_card');
    if (cards.length === 1 && CARD_PAYMENT.test(lower)) return aim(p, data, 'debt', cards[0], 'card');
    // Exact amounts only count for larger bills (rent, insurance), where a coincidence is unlikely.
    const sameAmount = data.bills.find((b) => b.amount >= 50_00 && b.amount === p.amount);
    if (sameAmount) return aim(p, data, 'bill', sameAmount, 'amount');
  }
  if (TRANSFER.test(lower)) {
    // "Overføring" / "overført" (Norwegian and Danish) and "överföring" (Swedish) mean transfer.
    return skip('Looks like a transfer or card payment');
  }
  if (p.type === 'income') {
    // Your regular pay: by name, by a bank text you chose before, or by an amount close
    // to it in the days around payday.
    const paid = data.incomes.filter((i) => hasPaySchedule(i) && i.amount > 0);
    const byText = findByText(paid, p.note);
    if (byText) return aim(p, data, 'pay', byText.item, byText.by);
    const byAmount = paid.find((i) => Math.abs(p.amount - i.amount) <= i.amount * 0.15 && paydayDueFor(i, p.date));
    if (byAmount) return aim(p, data, 'pay', byAmount, 'amount');
    return skip(data.incomes.length
      ? 'Income: your regular pay is already counted under Bills & income'
      : 'Income: add your regular pay under Bills & income, or tick this to count it as one-off income');
  }
  return p;
}

/** Money in that mentions Vipps is filed as Vipps (if that type still exists), the rest as Other income. */
export function incomeTypeFor(data, note) {
  const vipps = (data.incomeCategories || []).some((c) => c.id === 'in-vipps');
  return vipps && /vipps/i.test(note || '') ? 'in-vipps' : 'income';
}

/**
 * Turns parsed CSV rows into proposals.
 *   mapping: { date, description, amount, debit, credit, dateFormat, signMode, hasHeader }
 *   signMode: 'negative-is-spending' (bank accounts) or 'positive-is-spending' (credit cards)
 * Each valid proposal has: date, type ('expense' | 'income'), amount, note, categoryId,
 * action ('expense' | 'income' | 'bill' | 'debt' | 'saving'), targetId, month (bills),
 * include (false = proposed but unticked) and reason.
 */
export function buildImport(rows, mapping, data) {
  const body = mapping.hasHeader ? rows.slice(1) : rows;
  const categoryIds = new Set(data.categories.map((c) => c.id));
  const history = categoryHistory(data.transactions);
  const existing = new Set(data.transactions.map((t) => `${t.date}|${t.amount}|${t.type}|${merchantKey(t.note)}`));
  // A purchase split across categories still matches the bank's one row for it.
  const splits = new Map();
  for (const t of data.transactions) {
    if (t.splitId) {
      const s = splits.get(t.splitId) || { ...t, amount: 0 };
      s.amount += t.amount;
      splits.set(t.splitId, s);
    }
  }
  for (const t of splits.values()) existing.add(`${t.date}|${t.amount}|${t.type}|${merchantKey(t.note)}`);
  const out = [];

  body.forEach((row, index) => {
    const date = parseDate(row[mapping.date], mapping.dateFormat);
    const description = String(row[mapping.description] ?? '').replace(/\s+/g, ' ').trim().slice(0, 140);
    let signed = null; // positive = money in, negative = money out
    if (mapping.amount >= 0) {
      const v = parseMoney(row[mapping.amount]);
      if (v !== null) signed = mapping.signMode === 'positive-is-spending' ? -v : v;
    } else {
      const debit = parseMoney(row[mapping.debit]);
      const credit = parseMoney(row[mapping.credit]);
      if (debit || credit) signed = (credit ? Math.abs(credit) : 0) - (debit ? Math.abs(debit) : 0);
    }
    if (!date || signed === null || signed === 0) {
      out.push({ index, valid: false, raw: row, reason: !date ? "Couldn't read the date" : "Couldn't read the amount" });
      return;
    }
    const type = signed < 0 ? 'expense' : 'income';
    out.push(propose({
      index,
      valid: true,
      date,
      type,
      amount: Math.abs(signed),
      note: description,
      categoryId: type === 'income' ? 'income' : guessCategory(description, history, categoryIds),
      action: type,
      targetId: null,
      month: null,
      matchedBy: null,
      include: true,
      reason: '',
    }, data, existing));
  });
  return out;
}

/** What a row can be imported as: [value, label] for the review screen's picker. */
export function importChoices(p, data) {
  const out = p.type === 'expense' ? [['expense', 'Spending']] : [['income', 'One-off income']];
  if (p.type === 'expense') {
    for (const b of data.bills) out.push([`bill:${b.id}`, `Bill paid: ${b.name}`]);
    for (const d of data.debts) if (d.balance > 0 || d.id === p.targetId) out.push([`debt:${d.id}`, `Debt payment: ${d.name}`]);
  }
  for (const g of data.goals) out.push([`saving:${g.id}`, p.type === 'expense' ? `Savings: ${g.name}` : `Taken from savings: ${g.name}`]);
  if (p.type === 'income') for (const i of data.incomes) if (hasPaySchedule(i)) out.push([`pay:${i.id}`, `Pay arrived: ${i.name}`]);
  return out;
}

export function choiceOf(p) {
  return p.targetId ? `${p.action}:${p.targetId}` : p.action;
}

/** Applies a choice from the review screen (the value of importChoices) to a proposal. */
export function retarget(p, value, data) {
  const [action, targetId] = value.split(':');
  const list = { bill: data.bills, debt: data.debts, saving: data.goals, pay: data.incomes }[action];
  const item = list?.find((x) => x.id === targetId);
  if (item) return aim(p, data, action, item, 'user');
  return Object.assign(p, { action: p.type, targetId: null, month: null, matchedBy: 'user', include: true, reason: '' });
}

/** Remembers a bank text for a bill, debt, goal or pay chosen by amount, card or by hand. */
function learn(target, p) {
  if (p.matchedBy === 'name' || p.matchedBy === 'alias') return;
  const key = bankTextKey(p.note);
  if (key) target.aliases = [...(target.aliases || []).filter((a) => a !== key), key].slice(-10);
}

/**
 * Adds the kept proposals to `data` (mutating it). Payments of the same bill for the
 * same month add up (a twice-a-month bill). Returns a receipt: what was added, for
 * `undoImport`, and counts by action.
 */
export function applyImport(data, proposals, makeId) {
  const receipt = { transactions: [], debtPayments: [], contributions: [], bills: [], arrivals: [], counts: { expense: 0, income: 0, bill: 0, debt: 0, saving: 0, pay: 0 } };
  const billGroups = new Map();
  for (const p of proposals) {
    if (!p.valid || !p.include) continue;
    if (p.action === 'expense' || p.action === 'income') {
      const id = makeId();
      data.transactions.push({ id, date: p.date, type: p.action, amount: p.amount, categoryId: p.action === 'income' ? incomeTypeFor(data, p.note) : p.categoryId, note: p.note });
      receipt.transactions.push(id);
      receipt.counts[p.action] += 1;
    } else if (p.action === 'bill') {
      const key = `${p.targetId}|${p.month}`;
      if (!billGroups.has(key)) billGroups.set(key, []);
      billGroups.get(key).push(p);
    } else if (p.action === 'debt') {
      const debt = data.debts.find((d) => d.id === p.targetId);
      if (!debt) continue;
      const id = makeId();
      debt.payments.push({ id, date: p.date, amount: p.amount, note: p.note.slice(0, 100) });
      debt.balance = Math.max(0, debt.balance - p.amount);
      receipt.debtPayments.push({ debtId: debt.id, id });
      receipt.counts.debt += 1;
      learn(debt, p);
    } else if (p.action === 'pay') {
      const income = data.incomes.find((i) => i.id === p.targetId);
      if (!income || !p.due) continue;
      receipt.arrivals.push({ incomeId: income.id, before: structuredClone(income.arrivals || []) });
      recordPayArrival(income, p.due, p.date);
      receipt.counts.pay += 1;
      learn(income, p);
    } else if (p.action === 'saving') {
      const goal = data.goals.find((g) => g.id === p.targetId);
      if (!goal) continue;
      const id = makeId();
      goal.contributions.push({ id, date: p.date, amount: p.type === 'expense' ? p.amount : -p.amount });
      receipt.contributions.push({ goalId: goal.id, id });
      receipt.counts.saving += 1;
      learn(goal, p);
    }
  }
  for (const group of billGroups.values()) {
    const { targetId, month } = group[0];
    const bill = data.bills.find((b) => b.id === targetId);
    if (!bill) continue;
    const payments = bill.payments || [];
    const before = payments.find((x) => x.month === month);
    receipt.bills.push({ billId: bill.id, month, wasPaid: bill.paid[month] === true, before: before ? { ...before } : null });
    bill.paid[month] = true;
    bill.payments = [...payments.filter((x) => x.month !== month), {
      month,
      date: group.map((p) => p.date).sort().at(-1),
      amount: group.reduce((total, p) => total + p.amount, 0),
    }];
    receipt.counts.bill += 1;
    for (const p of group) learn(bill, p);
  }
  return receipt;
}

/** Takes an import back out, putting bills back the way they were. */
export function undoImport(data, receipt) {
  const ids = new Set(receipt.transactions);
  data.transactions = data.transactions.filter((t) => !ids.has(t.id));
  for (const { debtId, id } of receipt.debtPayments) {
    const debt = data.debts.find((d) => d.id === debtId);
    const payment = debt?.payments.find((x) => x.id === id);
    if (!payment) continue;
    debt.payments = debt.payments.filter((x) => x.id !== id);
    debt.balance += payment.amount;
  }
  for (const { goalId, id } of receipt.contributions) {
    const goal = data.goals.find((g) => g.id === goalId);
    if (goal) goal.contributions = goal.contributions.filter((x) => x.id !== id);
  }
  // Paydays: back to what was recorded before, the first change of each income first.
  for (const { incomeId, before } of [...(receipt.arrivals || [])].reverse()) {
    const income = data.incomes.find((i) => i.id === incomeId);
    if (income) income.arrivals = before;
  }
  for (const { billId, month, wasPaid, before } of receipt.bills) {
    const bill = data.bills.find((b) => b.id === billId);
    if (!bill) continue;
    bill.payments = (bill.payments || []).filter((x) => x.month !== month);
    if (wasPaid) {
      bill.paid[month] = true;
      if (before) bill.payments.push(before);
    } else {
      delete bill.paid[month];
    }
  }
}

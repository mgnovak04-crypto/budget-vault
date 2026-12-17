// Everything that moved money, in one list: spending and one-off income, bills marked
// paid, debt payments and savings. Bills, debts and goals keep their own payment
// records (that is what the dashboard's sums use); this shows them as transactions
// and lets each be corrected or undone from the list.

import { h, icon, modal, field, input, moneyInput, segmented, errorText, toast, confirmDialog } from '../dom.js';
import { money, parseMoney, centsToInput, dateLabel, monthLabel } from '../format.js';
import { billChargeForMonth, billDueDate, billPayment, monthOf } from '../finance.js';
import { categoryName, uid } from '../store.js';

export const KIND_LABELS = {
  expense: 'Spending',
  income: 'One-off income',
  bill: 'Bill',
  debt: 'Debt payment',
  saving: 'Savings',
};
const KIND_ICONS = { expense: 'cart', income: 'arrowIn', bill: 'receipt', debt: 'card', saving: 'piggy' };

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** Money leaving (+) or arriving (-) for one entry, for day totals. */
function outflow(entry) {
  return entry.kind === 'income' ? -entry.amount : entry.amount;
}

/** The text that is searched for an entry. */
export function activityText(data, entry) {
  return [entry.title, entry.note, KIND_LABELS[entry.kind], entry.categoryId ? categoryName(data, entry.categoryId) : '']
    .join(' ').toLowerCase();
}

function amountCell(entry) {
  const incoming = entry.kind === 'income' || entry.amount < 0;
  return h('span', { class: ['amount', incoming && 'pos'] },
    incoming ? `+${money(Math.abs(entry.amount))}` : money(entry.amount));
}

function badges(data, entry) {
  const out = [];
  if (entry.kind === 'expense') {
    out.push(h('span', { class: 'badge' }, categoryName(data, entry.categoryId)));
    if (entry.amount < 0) out.push(h('span', { class: 'badge badge-accent' }, 'Refund'));
    if (entry.split) out.push(h('span', { class: 'badge' }, 'Split'));
  } else if (entry.kind === 'income') {
    // The income type (Vipps, Birthday money, ...); untyped income just says Income.
    out.push(h('span', { class: 'badge badge-good' }, entry.categoryId && entry.categoryId !== 'income' ? categoryName(data, entry.categoryId) : 'Income'));
  } else if (entry.kind === 'bill') {
    out.push(h('span', { class: 'badge badge-accent' }, 'Bill'), h('span', { class: 'badge' }, categoryName(data, entry.categoryId)));
  } else if (entry.kind === 'debt') {
    out.push(h('span', { class: 'badge badge-accent' }, 'Debt payment'));
  } else {
    out.push(h('span', { class: 'badge badge-good' }, entry.amount < 0 ? 'Taken from savings' : 'Savings'));
  }
  return out;
}

export function activityRow(ctx, entry, onOpen) {
  const { data } = ctx;
  const title = entry.title || (entry.kind === 'expense' || entry.kind === 'income' ? categoryName(data, entry.categoryId) : KIND_LABELS[entry.kind]);
  return h('button', { type: 'button', class: ['tx-row', `kind-${entry.kind}`], onclick: () => onOpen(entry) },
    h('span', { class: 'tx-icon', 'aria-hidden': 'true' }, icon(KIND_ICONS[entry.kind])),
    h('span', { class: 'tx-main' },
      h('span', { class: 'title' }, title),
      h('span', { class: 'tx-badges' }, badges(data, entry)),
      entry.note ? h('span', { class: 'tx-note' }, entry.note) : null),
    amountCell(entry));
}

/** Entries grouped under day headings, each with what left your accounts that day. */
export function activityDays(ctx, entries, onOpen, { year = false } = {}) {
  const groups = [];
  for (const entry of entries) {
    if (!groups.length || groups[groups.length - 1].date !== entry.date) groups.push({ date: entry.date, items: [] });
    groups[groups.length - 1].items.push(entry);
  }
  return groups.map((g) => {
    const out = g.items.reduce((total, e) => total + outflow(e), 0);
    return h('div', { class: 'tx-group' },
      h('div', { class: 'tx-day' },
        h('span', dateLabel(g.date, { weekday: true, year })),
        out > 0 ? h('span', { class: 'num' }, money(out)) : null),
      g.items.map((e) => activityRow(ctx, e, onOpen)));
  });
}

// ---------- Bills ----------

/**
 * Marks a bill paid for a month and records the payment at its usual amount, dated
 * today: the moment you say you paid, even ahead of its due date or for next month.
 * Only a month already gone is dated on its due date (ticked off afterwards).
 */
export function markBillPaid(ctx, billId, key, { quiet = false } = {}) {
  const bill = ctx.data.bills.find((b) => b.id === billId);
  if (!bill || bill.paid[key]) return;
  const date = key < monthOf(ctx.today) ? billDueDate(bill, key) || `${key}-01` : ctx.today;
  ctx.update((d) => {
    const target = d.bills.find((b) => b.id === billId);
    if (!target) return;
    target.paid[key] = true;
    target.payments = (target.payments || []).filter((p) => p.month !== key);
    target.payments.push({ month: key, date, amount: billChargeForMonth(target) });
  });
  if (!quiet) {
    const ahead = key > monthOf(ctx.today) ? ` for ${monthLabel(key)}` : '';
    toast(`${bill.name} marked paid${ahead}. It's in your transactions.`, 'info', 0, {
      label: 'Undo',
      run: () => markBillUnpaid(ctx, billId, key, { quiet: true }),
    });
  }
}

export function markBillUnpaid(ctx, billId, key, { quiet = false } = {}) {
  const bill = ctx.data.bills.find((b) => b.id === billId);
  if (!bill || !bill.paid[key]) return;
  const kept = (bill.payments || []).find((p) => p.month === key);
  ctx.update((d) => {
    const target = d.bills.find((b) => b.id === billId);
    if (!target) return;
    delete target.paid[key];
    target.payments = (target.payments || []).filter((p) => p.month !== key);
  });
  if (!quiet) {
    toast(`${bill.name} marked unpaid.`, 'info', 0, {
      label: 'Undo',
      run: () => ctx.update((d) => {
        const target = d.bills.find((b) => b.id === billId);
        if (!target || target.paid[key]) return;
        target.paid[key] = true;
        if (kept) target.payments = [...(target.payments || []), { ...kept }];
      }),
    });
  }
}

/** Correct when, and how much, a bill was paid - or mark it unpaid again. */
export function billPaymentDialog(ctx, billId, key) {
  const bill = ctx.data.bills.find((b) => b.id === billId);
  const payment = bill && billPayment(bill, key);
  if (!payment) return;
  const amount = moneyInput({ required: true, value: centsToInput(payment.amount) });
  const date = input({ type: 'date', required: true, value: payment.date });
  const error = errorText();
  const form = h('form', { class: 'stack', novalidate: true },
    h('p', { class: 'muted small' },
      `${bill.name}, ${monthLabel(key)}. Usually ${money(billChargeForMonth(bill))}. The date is when you paid: paying early still counts for ${monthLabel(key)}.`,
      bill.frequency === 'monthly' ? ' If you paid a different amount, enter it: this month\'s budget uses what you paid.' : ''),
    h('div', { class: 'form-grid' }, field('Amount paid', amount), field('Date paid', date)),
    error,
    h('div', { class: 'modal-actions' },
      h('button', {
        type: 'button',
        class: 'btn btn-danger left',
        onclick: () => {
          dlg.close();
          markBillUnpaid(ctx, billId, key);
        },
      }, 'Mark unpaid'),
      h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Cancel'),
      h('button', { type: 'submit', class: 'btn btn-primary' }, 'Save')));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const cents = parseMoney(amount.value);
    if (cents === null || cents < 0) { error.textContent = 'Enter the amount paid (0 or more).'; return; }
    if (!ISO.test(date.value)) { error.textContent = 'Choose a date.'; return; }
    ctx.update((d) => {
      const target = d.bills.find((b) => b.id === billId);
      if (!target) return;
      target.paid[key] = true;
      target.payments = (target.payments || []).filter((p) => p.month !== key);
      target.payments.push({ month: key, date: date.value, amount: cents });
    });
    dlg.close();
    toast('Payment saved.');
  });
  const dlg = modal(`Paid · ${bill.name}`, form);
}

// ---------- Debt payments ----------

function addDebtPayment(d, debtId, payment) {
  const target = d.debts.find((x) => x.id === debtId);
  if (!target || target.payments.some((p) => p.id === payment.id)) return;
  target.payments.push({ ...payment });
  target.balance = Math.max(0, target.balance - payment.amount);
}

function removeDebtPayment(d, debtId, paymentId) {
  const target = d.debts.find((x) => x.id === debtId);
  const payment = target?.payments.find((p) => p.id === paymentId);
  if (!payment) return;
  target.payments = target.payments.filter((p) => p.id !== paymentId);
  target.balance += payment.amount;
}

/** Removes a recorded debt payment (adding it back to the balance), with Undo. */
export function deleteDebtPayment(ctx, debtId, paymentId) {
  const debt = ctx.data.debts.find((x) => x.id === debtId);
  const payment = debt?.payments.find((p) => p.id === paymentId);
  if (!payment) return;
  const kept = { ...payment };
  ctx.update((d) => removeDebtPayment(d, debtId, paymentId));
  toast(`Payment removed and ${money(kept.amount)} added back to ${debt.name}.`, 'info', 0, {
    label: 'Undo',
    run: () => ctx.update((d) => addDebtPayment(d, debtId, kept)),
  });
}

/**
 * Correct a recorded debt payment. A change is saved as a new payment replacing the
 * old one, so the balance follows (and two devices' changes combine correctly).
 */
export function debtPaymentDialog(ctx, debtId, paymentId) {
  const debt = ctx.data.debts.find((x) => x.id === debtId);
  const payment = debt?.payments.find((p) => p.id === paymentId);
  if (!payment) return;
  const amount = moneyInput({ required: true, value: centsToInput(payment.amount) });
  const date = input({ type: 'date', required: true, value: payment.date });
  const note = input({ maxlength: 100, placeholder: 'Optional', value: payment.note });
  const error = errorText();
  const form = h('form', { class: 'stack', novalidate: true },
    h('p', { class: 'muted small' }, `${debt.name}: balance now ${money(debt.balance)}. Changing the amount updates the balance.`),
    h('div', { class: 'form-grid' }, field('Amount paid', amount), field('Date', date), h('div', { class: 'full' }, field('Note', note))),
    error,
    h('div', { class: 'modal-actions' },
      h('button', {
        type: 'button',
        class: 'btn btn-danger left',
        onclick: () => {
          dlg.close();
          deleteDebtPayment(ctx, debtId, paymentId);
        },
      }, icon('trash'), 'Delete'),
      h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Cancel'),
      h('button', { type: 'submit', class: 'btn btn-primary' }, 'Save')));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const cents = parseMoney(amount.value);
    if (!cents || cents <= 0) { error.textContent = 'Enter an amount greater than zero.'; return; }
    if (!ISO.test(date.value)) { error.textContent = 'Choose a date.'; return; }
    const changed = cents !== payment.amount || date.value !== payment.date || note.value.trim() !== payment.note;
    if (changed) {
      ctx.update((d) => {
        removeDebtPayment(d, debtId, paymentId);
        addDebtPayment(d, debtId, { id: uid(), date: date.value, amount: cents, note: note.value.trim().slice(0, 100) });
      });
    }
    dlg.close();
    if (changed) toast('Payment saved.');
  });
  const dlg = modal(`Payment · ${debt.name}`, form);
}

// ---------- Savings ----------

/** Correct or remove money moved to (or taken from) a savings goal. */
export function contributionDialog(ctx, goalId, contributionId) {
  const goal = ctx.data.goals.find((g) => g.id === goalId);
  const entry = goal?.contributions.find((c) => c.id === contributionId);
  if (!entry) return;
  let direction = entry.amount < 0 ? 'withdraw' : 'add';
  const amount = moneyInput({ required: true, value: centsToInput(Math.abs(entry.amount)) });
  const date = input({ type: 'date', required: true, value: entry.date });
  const error = errorText();
  const form = h('form', { class: 'stack', novalidate: true },
    segmented('edit-direction', [['add', 'Added'], ['withdraw', 'Taken out']], direction, (v) => { direction = v; }),
    h('div', { class: 'form-grid' }, field('Amount', amount), field('Date', date)),
    error,
    h('div', { class: 'modal-actions' },
      h('button', {
        type: 'button',
        class: 'btn btn-danger left',
        onclick: async () => {
          dlg.close();
          const ok = await confirmDialog({
            title: 'Remove this entry?',
            message: `It comes off ${goal.name}'s progress. Your actual money is not affected.`,
            confirmLabel: 'Remove',
            danger: true,
          });
          if (!ok) return;
          const kept = { ...entry };
          ctx.update((d) => {
            const target = d.goals.find((g) => g.id === goalId);
            if (target) target.contributions = target.contributions.filter((c) => c.id !== contributionId);
          });
          toast('Removed.', 'info', 0, {
            label: 'Undo',
            run: () => ctx.update((d) => {
              const target = d.goals.find((g) => g.id === goalId);
              if (target && !target.contributions.some((c) => c.id === kept.id)) target.contributions.push(kept);
            }),
          });
        },
      }, icon('trash'), 'Remove'),
      h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Cancel'),
      h('button', { type: 'submit', class: 'btn btn-primary' }, 'Save')));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const cents = parseMoney(amount.value);
    if (!cents || cents <= 0) { error.textContent = 'Enter an amount greater than zero.'; return; }
    if (!ISO.test(date.value)) { error.textContent = 'Choose a date.'; return; }
    ctx.update((d) => {
      const target = d.goals.find((g) => g.id === goalId)?.contributions.find((c) => c.id === contributionId);
      if (!target) return;
      target.amount = direction === 'add' ? cents : -cents;
      target.date = date.value;
    });
    dlg.close();
    toast('Saved.');
  });
  const dlg = modal(goal.name, form);
}

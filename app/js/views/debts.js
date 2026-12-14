import { h, icon, modal, field, input, moneyInput, select, errorText, toast, confirmDialog } from '../dom.js';
import { money, parseMoney, centsToInput, dateLabel, percent } from '../format.js';
import { debtStats, monthlyInterest, paymentsIn, monthOf } from '../finance.js';
import { DEBT_KINDS, uid, applyEdits } from '../store.js';
import { card, stat, empty, addButton, meter, DAY_OPTIONS, ordinal, callout, learnedTexts } from './common.js';
import { debtPaymentDialog, deleteDebtPayment } from './activity.js';

const KIND_OPTIONS = Object.entries(DEBT_KINDS);

export function debtDialog(ctx, existing) {
  const item = existing || { name: '', kind: 'credit_card', balance: null, apr: '', minPayment: null, dueDay: 1 };
  const before = existing ? structuredClone(existing) : null; // to save only what the user changes
  const name = input({ name: 'name', required: true, maxlength: 60, placeholder: 'e.g. Visa card, Car loan', value: item.name });
  const kind = select(KIND_OPTIONS, item.kind);
  const balance = moneyInput({ name: 'balance', required: true, value: item.balance != null ? centsToInput(item.balance) : '' });
  const apr = input({ name: 'apr', inputmode: 'decimal', placeholder: 'e.g. 24.99', value: item.apr === '' ? '' : String(item.apr) });
  const minPayment = moneyInput({ name: 'minimum', required: true, value: item.minPayment != null ? centsToInput(item.minPayment) : '' });
  const dueDay = select(DAY_OPTIONS, String(item.dueDay));
  const aliases = [...(item.aliases || [])];
  const warning = h('div');
  const check = () => {
    const b = parseMoney(balance.value) || 0;
    const r = Number(apr.value) || 0;
    const m = parseMoney(minPayment.value) || 0;
    const interest = Math.round((b * r) / 1200);
    warning.replaceChildren(b > 0 && r > 0 && m > 0 && m <= interest
      ? callout('warning', 'This minimum doesn\'t cover the interest', `About ${money(interest)} of interest is charged each month, so the balance would grow.`)
      : b > 0 && r > 0 ? h('p', { class: 'field-hint' }, `About ${money(interest)} of interest per month at this balance.`) : '');
  };
  for (const el of [balance, apr, minPayment]) el.addEventListener('input', check);
  check();
  const error = errorText();
  const form = h('form', { class: 'stack', novalidate: true },
    h('div', { class: 'form-grid' },
      field('Name', name),
      field('Type', kind),
      field('Current balance', balance),
      field('Interest rate (APR %)', apr, 'Find it on your statement. Use 0 for interest-free.'),
      field('Minimum monthly payment', minPayment),
      field('Payment due day', dueDay)),
    warning,
    learnedTexts(aliases),
    error,
    h('div', { class: 'modal-actions' },
      existing ? h('button', {
        type: 'button',
        class: 'btn btn-danger left',
        onclick: async () => {
          dlg.close();
          const ok = await confirmDialog({
            title: `Delete ${existing.name}?`,
            message: 'This removes the debt and its payment history.',
            confirmLabel: 'Delete debt',
            danger: true,
          });
          if (ok) ctx.update((d) => { d.debts = d.debts.filter((x) => x.id !== existing.id); });
        },
      }, icon('trash'), 'Delete') : null,
      h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Cancel'),
      h('button', { type: 'submit', class: 'btn btn-primary' }, existing ? 'Save' : 'Add debt')));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const b = parseMoney(balance.value);
    const r = apr.value.trim() === '' ? 0 : Number(apr.value.replace('%', ''));
    const m = parseMoney(minPayment.value);
    if (!name.value.trim()) { error.textContent = 'Give this debt a name.'; return; }
    if (b === null || b < 0) { error.textContent = 'Enter the current balance.'; return; }
    if (!Number.isFinite(r) || r < 0 || r > 100) { error.textContent = 'Enter the APR as a percentage between 0 and 100.'; return; }
    if (m === null || m < 0) { error.textContent = 'Enter the minimum monthly payment (0 if none).'; return; }
    const record = {
      id: existing?.id || uid(),
      name: name.value.trim(),
      kind: kind.value,
      balance: b,
      startBalance: Math.max(b, existing?.startBalance || 0),
      apr: Math.round(r * 100) / 100,
      minPayment: m,
      dueDay: Number(dueDay.value),
      payments: existing?.payments || [],
      aliases,
    };
    ctx.update((d) => {
      const i = d.debts.findIndex((x) => x.id === record.id);
      if (i >= 0) d.debts[i] = applyEdits(d.debts[i], before, record); else d.debts.push(record);
    });
    dlg.close();
    toast(existing ? 'Debt saved.' : 'Debt added.');
  });
  const dlg = modal(existing ? `Edit ${existing.name}` : 'Add a debt', form);
}

export function recordPaymentDialog(ctx, debtId) {
  const debt = ctx.data.debts.find((d) => d.id === debtId);
  if (!debt) return;
  const amount = moneyInput({ required: true, value: centsToInput(Math.min(debt.minPayment || debt.balance, debt.balance)) });
  const date = input({ type: 'date', required: true, value: ctx.today });
  const note = input({ maxlength: 100, placeholder: 'Optional' });
  const error = errorText();
  const form = h('form', { class: 'stack', novalidate: true },
    h('p', { class: 'muted small' }, `Current balance ${money(debt.balance)}. The payment comes off the balance and shows in your transactions. Use "Update balance" when your statement shows interest added.`),
    h('div', { class: 'form-grid' }, field('Amount paid', amount), field('Date', date), h('div', { class: 'full' }, field('Note', note))),
    error,
    h('div', { class: 'modal-actions' },
      h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Cancel'),
      h('button', { type: 'submit', class: 'btn btn-primary' }, 'Record payment')));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const cents = parseMoney(amount.value);
    if (!cents || cents <= 0) { error.textContent = 'Enter an amount greater than zero.'; return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date.value)) { error.textContent = 'Choose a date.'; return; }
    const paymentId = uid();
    ctx.update((d) => {
      const target = d.debts.find((x) => x.id === debtId);
      if (!target) return;
      target.payments.push({ id: paymentId, date: date.value, amount: cents, note: note.value.trim() });
      target.balance = Math.max(0, target.balance - cents);
    });
    dlg.close();
    const after = ctx.data.debts.find((x) => x.id === debtId);
    const undo = {
      label: 'Undo',
      run: () => ctx.update((d) => {
        const target = d.debts.find((x) => x.id === debtId);
        const payment = target?.payments.find((p) => p.id === paymentId);
        if (!payment) return;
        target.payments = target.payments.filter((p) => p.id !== paymentId);
        target.balance += payment.amount;
      }),
    };
    toast(after && after.balance === 0 ? `🎉 ${debt.name} is paid off!` : 'Payment recorded. It\'s in your transactions.', 'info', 0, undo);
  });
  const dlg = modal(`Record a payment · ${debt.name}`, form);
}

function balanceDialog(ctx, debt) {
  const balance = moneyInput({ required: true, value: centsToInput(debt.balance) });
  const error = errorText();
  const form = h('form', { class: 'stack', novalidate: true },
    h('p', { class: 'muted small' }, 'Enter the balance from your latest statement. This keeps the payoff plan accurate after interest and fees are added.'),
    field('Current balance', balance),
    error,
    h('div', { class: 'modal-actions' },
      h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Cancel'),
      h('button', { type: 'submit', class: 'btn btn-primary' }, 'Update balance')));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const cents = parseMoney(balance.value);
    if (cents === null || cents < 0) { error.textContent = 'Enter the balance (0 or more).'; return; }
    ctx.update((d) => {
      const target = d.debts.find((x) => x.id === debt.id);
      if (!target) return;
      target.balance = cents;
      target.startBalance = Math.max(target.startBalance, cents);
    });
    dlg.close();
  });
  const dlg = modal(`Update balance · ${debt.name}`, form);
}

function debtCard(ctx, debt) {
  const interest = monthlyInterest(debt);
  const paidOff = debt.startBalance > 0 ? (debt.startBalance - debt.balance) / debt.startBalance : 0;
  const thisMonth = paymentsIn(debt, monthOf(ctx.today));
  const history = [...debt.payments].sort((a, b) => b.date.localeCompare(a.date));
  return h('section', { class: 'card debt-card' },
    h('div', { class: 'row between top' },
      h('div', {},
        h('h2', debt.name),
        h('div', { class: 'row', style: { gap: '6px', marginTop: '4px' } },
          h('span', { class: 'badge' }, DEBT_KINDS[debt.kind]),
          debt.balance === 0 ? h('span', { class: 'badge badge-good' }, icon('check'), 'Paid off') : null,
          thisMonth > 0 ? h('span', { class: 'badge badge-accent' }, `Paid ${money(thisMonth)} this month`) : null)),
      h('div', { class: 'row' },
        debt.balance > 0 ? h('button', { type: 'button', class: 'btn btn-sm btn-primary', onclick: () => recordPaymentDialog(ctx, debt.id) }, 'Record payment') : null,
        h('button', { type: 'button', class: 'btn btn-sm', onclick: () => balanceDialog(ctx, debt) }, 'Update balance'),
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Edit ${debt.name}`, onclick: () => debtDialog(ctx, debt) }, icon('edit')))),
    h('div', { class: 'debt-figures' },
      h('div', {}, h('div', { class: 'k' }, 'Balance'), h('div', { class: 'v', style: { fontSize: '1.25rem' } }, money(debt.balance))),
      h('div', {}, h('div', { class: 'k' }, 'APR'), h('div', { class: 'v' }, `${debt.apr}%`)),
      h('div', {}, h('div', { class: 'k' }, 'Minimum'), h('div', { class: 'v' }, money(debt.minPayment))),
      h('div', {}, h('div', { class: 'k' }, 'Due'), h('div', { class: 'v' }, `${ordinal(debt.dueDay)} of the month`)),
      h('div', {}, h('div', { class: 'k' }, 'Interest / month'), h('div', { class: 'v' }, money(interest)))),
    debt.startBalance > 0 ? h('div', { class: 'stack-sm' },
      meter(paidOff, { done: debt.balance === 0 }),
      h('span', { class: 'small muted' }, `${percent(paidOff)} paid off since you started tracking (${money(debt.startBalance)}).`)) : null,
    debt.balance > 0 && debt.apr > 0 && debt.minPayment <= interest
      ? callout('danger', 'The minimum payment doesn\'t cover interest', 'Pay more than the interest each month, or the balance will keep growing.') : null,
    history.length ? h('details', { class: 'disclosure' },
      h('summary', `Payment history (${history.length})`),
      h('div', { class: 'list' }, history.slice(0, 24).map((p) => h('div', { class: 'list-item' },
        h('div', { class: 'grow' }, h('div', { class: 'title' }, dateLabel(p.date, { year: true })), p.note ? h('div', { class: 'meta' }, p.note) : null),
        h('span', { class: 'num strong' }, money(p.amount)),
        h('button', {
          type: 'button',
          class: 'icon-btn',
          'aria-label': `Edit payment of ${money(p.amount)}`,
          title: 'Edit payment',
          onclick: () => debtPaymentDialog(ctx, debt.id, p.id),
        }, icon('edit')),
        h('button', {
          type: 'button',
          class: 'icon-btn',
          'aria-label': 'Remove payment',
          title: 'Remove payment (adds it back to the balance)',
          onclick: () => deleteDebtPayment(ctx, debt.id, p.id),
        }, icon('x')))))) : null);
}

export function debtsView(ctx) {
  const { data } = ctx;
  const stats = debtStats(data.debts);
  const paidSoFar = Math.max(0, stats.totalStart - data.debts.reduce((a, d) => a + d.balance, 0));
  const sorted = [...data.debts].sort((a, b) => (b.balance > 0) - (a.balance > 0) || b.apr - a.apr);
  return h('div', { class: 'stack-lg' },
    h('div', { class: 'kpis' },
      stat('Total debt', money(stats.totalBalance), stats.count ? `Across ${stats.count} ${stats.count === 1 ? 'debt' : 'debts'}` : 'Nothing owed'),
      stat('Minimum payments', money(stats.totalMinimum), 'Due every month'),
      stat('Average APR', stats.totalBalance ? `${Number(stats.weightedApr.toFixed(2))}%` : '—', 'Weighted by balance'),
      stat('Interest per month', money(stats.monthlyInterest), 'At today\'s balances')),
    stats.totalStart > 0 ? card('Progress', `${money(paidSoFar)} paid down of ${money(stats.totalStart)}`,
      meter(stats.totalStart ? paidSoFar / stats.totalStart : 0, { done: stats.totalBalance === 0 })) : null,
    h('div', { class: 'row between' },
      h('a', { class: 'btn', href: '#/payoff' }, icon('trend'), 'See your payoff plan'),
      addButton('Add debt', () => debtDialog(ctx))),
    data.debts.length
      ? h('div', { class: 'stack' }, sorted.map((d) => debtCard(ctx, d)))
      : card(null, null, empty('Add credit cards, loans or any money you owe to build a payoff plan.', 'Add debt', () => debtDialog(ctx))));
}

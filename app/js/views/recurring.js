import { h, icon, modal, field, input, moneyInput, select, checkbox, errorText, toast } from '../dom.js';
import { money, parseMoney, centsToInput } from '../format.js';
import { toMonthly, recurringIncome, fixedBills, monthOf, detectRecurringCharges } from '../finance.js';
import { categoryName, categoryOptions, uid, applyEdits } from '../store.js';
import {
  cardWithActions, stat, empty, addButton, iconButton, FREQUENCY_OPTIONS, frequencyLabel, DAY_OPTIONS,
  MONTH_OPTIONS, ordinal,
} from './common.js';

function incomeDialog(ctx, existing) {
  const item = existing || { name: '', amount: null, frequency: 'biweekly' };
  const before = existing ? structuredClone(existing) : null; // to save only what the user changes
  const name = input({ name: 'name', required: true, maxlength: 60, placeholder: 'e.g. Paycheck', value: item.name });
  const amount = moneyInput({ name: 'amount', required: true, value: item.amount != null ? centsToInput(item.amount) : '' });
  const frequency = select(FREQUENCY_OPTIONS, item.frequency);
  const preview = h('p', { class: 'field-hint' });
  const updatePreview = () => {
    const cents = parseMoney(amount.value);
    preview.textContent = cents > 0 ? `About ${money(toMonthly(cents, frequency.value))} a month.` : '';
  };
  amount.addEventListener('input', updatePreview);
  frequency.addEventListener('change', updatePreview);
  updatePreview();
  const error = errorText();
  const form = h('form', { class: 'stack', novalidate: true },
    h('div', { class: 'form-grid' },
      h('div', { class: 'full' }, field('Name', name)),
      field('Take-home amount', amount, 'What lands in your account, after taxes.'),
      field('How often', frequency)),
    preview,
    error,
    h('div', { class: 'modal-actions' },
      existing ? h('button', {
        type: 'button',
        class: 'btn btn-danger left',
        onclick: () => {
          ctx.update((d) => { d.incomes = d.incomes.filter((i) => i.id !== existing.id); });
          dlg.close();
        },
      }, icon('trash'), 'Delete') : null,
      h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Cancel'),
      h('button', { type: 'submit', class: 'btn btn-primary' }, existing ? 'Save' : 'Add income')));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const cents = parseMoney(amount.value);
    if (!name.value.trim()) { error.textContent = 'Give this income a name.'; return; }
    if (!cents || cents <= 0) { error.textContent = 'Enter an amount greater than zero.'; return; }
    const record = { id: existing?.id || uid(), name: name.value.trim(), amount: cents, frequency: frequency.value };
    ctx.update((d) => {
      const i = d.incomes.findIndex((x) => x.id === record.id);
      if (i >= 0) d.incomes[i] = applyEdits(d.incomes[i], before, record); else d.incomes.push(record);
    });
    dlg.close();
    toast(existing ? 'Income saved.' : 'Income added.');
  });
  const dlg = modal(existing ? 'Edit income' : 'Add income', form);
}

function billDialog(ctx, existing, preset = {}) {
  const item = existing || { name: '', amount: null, frequency: 'monthly', dueDay: 1, dueMonth: 1, categoryId: 'housing', autopay: false, paid: {}, ...preset };
  const before = existing ? structuredClone(existing) : null; // to save only what the user changes
  const name = input({ name: 'name', required: true, maxlength: 60, placeholder: 'e.g. Rent, Car insurance, Netflix', value: item.name });
  const amount = moneyInput({ name: 'amount', required: true, value: item.amount != null ? centsToInput(item.amount) : '' });
  const frequency = select(FREQUENCY_OPTIONS, item.frequency);
  const dueDay = select(DAY_OPTIONS, String(item.dueDay));
  const dueMonth = select(MONTH_OPTIONS, String(item.dueMonth));
  const category = select(categoryOptions(ctx.data), item.categoryId);
  const autopay = checkbox('Paid automatically (autopay)', item.autopay);
  const dueDayField = field('Due day', dueDay);
  const dueMonthField = field('Due in', dueMonth, 'For quarterly bills, the first month it is due.');
  const preview = h('p', { class: 'field-hint' });
  const sync = () => {
    const f = frequency.value;
    dueDayField.hidden = f === 'weekly' || f === 'biweekly';
    dueMonthField.hidden = f !== 'quarterly' && f !== 'yearly';
    const cents = parseMoney(amount.value);
    preview.textContent = cents > 0 && f !== 'monthly'
      ? `Set aside about ${money(toMonthly(cents, f))} a month for this bill.` : '';
  };
  frequency.addEventListener('change', sync);
  amount.addEventListener('input', sync);
  sync();
  const error = errorText();
  const form = h('form', { class: 'stack', novalidate: true },
    h('div', { class: 'form-grid' },
      h('div', { class: 'full' }, field('Name', name)),
      field('Amount', amount),
      field('How often', frequency),
      dueDayField,
      dueMonthField,
      field('Category', category)),
    preview,
    autopay.el,
    error,
    h('div', { class: 'modal-actions' },
      existing ? h('button', {
        type: 'button',
        class: 'btn btn-danger left',
        onclick: () => {
          ctx.update((d) => { d.bills = d.bills.filter((b) => b.id !== existing.id); });
          dlg.close();
        },
      }, icon('trash'), 'Delete') : null,
      h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Cancel'),
      h('button', { type: 'submit', class: 'btn btn-primary' }, existing ? 'Save' : 'Add bill')));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const cents = parseMoney(amount.value);
    if (!name.value.trim()) { error.textContent = 'Give this bill a name.'; return; }
    if (!cents || cents <= 0) { error.textContent = 'Enter an amount greater than zero.'; return; }
    const record = {
      id: existing?.id || uid(),
      name: name.value.trim(),
      amount: cents,
      frequency: frequency.value,
      dueDay: Number(dueDay.value),
      dueMonth: Number(dueMonth.value),
      categoryId: category.value,
      autopay: autopay.box.checked,
      paid: existing?.paid || {},
    };
    ctx.update((d) => {
      const i = d.bills.findIndex((x) => x.id === record.id);
      if (i >= 0) d.bills[i] = applyEdits(d.bills[i], before, record); else d.bills.push(record);
    });
    dlg.close();
    toast(existing ? 'Bill saved.' : 'Bill added.');
  });
  const dlg = modal(existing ? 'Edit bill' : 'Add a fixed bill', form);
}

function dueText(bill) {
  if (bill.frequency === 'weekly' || bill.frequency === 'biweekly') return frequencyLabel(bill.frequency);
  const day = ordinal(bill.dueDay);
  if (bill.frequency === 'yearly') return `${MONTH_OPTIONS[bill.dueMonth - 1][1]} ${day}`;
  if (bill.frequency === 'quarterly') return `${day}, every 3 months`;
  if (bill.frequency === 'semimonthly') return `${day} & ${ordinal(bill.dueDay + 15 <= 31 ? bill.dueDay + 15 : bill.dueDay - 15)}`;
  return `${day} of the month`;
}

export function recurringView(ctx) {
  const { data, today } = ctx;
  const income = recurringIncome(data);
  const bills = fixedBills(data);
  const key = monthOf(today);

  const incomeCard = cardWithActions('Income', 'Regular take-home pay. One-off income goes in Transactions.',
    addButton('Add income', () => incomeDialog(ctx), false),
    data.incomes.length
      ? h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
        h('thead', {}, h('tr', {}, h('th', 'Source'), h('th', 'How often'), h('th', { class: 'r' }, 'Amount'), h('th', { class: 'r' }, 'Per month'), h('th', ''))),
        h('tbody', {}, data.incomes.map((i) => h('tr', { class: 'clickable', onclick: () => incomeDialog(ctx, i) },
          h('td', { class: 'strong' }, i.name),
          h('td', { class: 'muted' }, frequencyLabel(i.frequency)),
          h('td', { class: 'r' }, money(i.amount)),
          h('td', { class: 'r strong' }, money(toMonthly(i.amount, i.frequency))),
          h('td', { class: 'actions' }, iconButton('edit', `Edit ${i.name}`, (e) => { e.stopPropagation(); incomeDialog(ctx, i); }))))),
        h('tfoot', {}, h('tr', {}, h('td', { colspan: 3 }, 'Total monthly income'), h('td', { class: 'r' }, money(income)), h('td', ''))))
      )
      : empty('Add your paycheck and any other regular income.', 'Add income', () => incomeDialog(ctx)));

  const sorted = [...data.bills].sort((a, b) => toMonthly(b.amount, b.frequency) - toMonthly(a.amount, a.frequency));
  const billsCard = cardWithActions('Fixed bills', 'Expenses that stay the same: rent, insurance, phone, subscriptions.',
    addButton('Add bill', () => billDialog(ctx), false),
    data.bills.length
      ? h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
        h('thead', {}, h('tr', {},
          h('th', 'Bill'), h('th', 'Category'), h('th', 'Due'), h('th', { class: 'r' }, 'Amount'), h('th', { class: 'r' }, 'Per month'),
          h('th', {}, 'Paid this month'), h('th', ''))),
        h('tbody', {}, sorted.map((b) => {
          const paidBox = h('input', {
            type: 'checkbox',
            checked: b.paid[key] === true,
            'aria-label': `${b.name} paid this month`,
            onclick: (e) => e.stopPropagation(),
            onchange: (e) => ctx.update((d) => {
              const bill = d.bills.find((x) => x.id === b.id);
              if (!bill) return;
              if (e.target.checked) bill.paid[key] = true; else delete bill.paid[key];
            }),
          });
          return h('tr', { class: 'clickable', onclick: () => billDialog(ctx, b) },
            h('td', {}, h('span', { class: 'strong' }, b.name), b.autopay ? h('span', { class: 'badge', style: { marginLeft: '6px' } }, 'Autopay') : null),
            h('td', { class: 'muted' }, categoryName(data, b.categoryId)),
            h('td', { class: 'muted nowrap' }, dueText(b)),
            h('td', { class: 'r' }, money(b.amount)),
            h('td', { class: 'r strong' }, money(toMonthly(b.amount, b.frequency))),
            h('td', {}, paidBox),
            h('td', { class: 'actions' }, iconButton('edit', `Edit ${b.name}`, (e) => { e.stopPropagation(); billDialog(ctx, b); })));
        })),
        h('tfoot', {}, h('tr', {}, h('td', { colspan: 4 }, 'Total per month'), h('td', { class: 'r' }, money(bills)), h('td', { colspan: 2 }, '')))))
      : empty('Add the bills that cost the same every month (or every year).', 'Add bill', () => billDialog(ctx)));

  return h('div', { class: 'stack-lg' },
    h('div', { class: 'kpis' },
      stat('Monthly income', money(income), 'After taxes'),
      stat('Fixed bills', money(bills), income ? `${Math.round((bills / income) * 100)}% of income` : 'Per month, on average'),
      stat('Left for everything else', money(income - bills), 'Debt, savings and day-to-day spending', income - bills < 0 ? 'neg' : '')),
    incomeCard,
    billsCard,
    subscriptionsCard(ctx));
}

/** Subscriptions you know about, plus repeating charges spotted in your transactions. */
function subscriptionsCard(ctx) {
  const { data, today } = ctx;
  const subs = data.bills.filter((b) => b.categoryId === 'subscriptions');
  const monthly = subs.reduce((a, b) => a + toMonthly(b.amount, b.frequency), 0);
  const found = detectRecurringCharges(data, today);
  if (!subs.length && !found.length) return null;
  return cardWithActions('Subscriptions & repeating charges',
    subs.length ? `Your subscriptions cost ${money(monthly * 12, { whole: true })} a year. Cancel the ones you no longer use.` : 'Small monthly charges add up over a year.',
    null,
    subs.length ? h('div', { class: 'list' }, subs.map((b) => h('div', { class: 'list-item' },
      h('div', { class: 'grow' }, h('div', { class: 'title' }, b.name), h('div', { class: 'meta' }, `${money(toMonthly(b.amount, b.frequency) * 12, { whole: true })} a year`)),
      h('span', { class: 'num strong' }, `${money(toMonthly(b.amount, b.frequency))}/mo`)))) : null,
    found.length ? h('div', { style: { marginTop: subs.length ? '16px' : '0' } },
      h('h3', { style: { marginBottom: '6px' } }, 'Found in your transactions'),
      h('p', { class: 'small muted' }, 'These charged about the same amount most months but aren\'t in your bills. Add the ones that are fixed so your budget counts them.'),
      h('div', { class: 'list' }, found.slice(0, 8).map((f) => h('div', { class: 'list-item' },
        h('div', { class: 'grow' },
          h('div', { class: 'title' }, f.name),
          h('div', { class: 'meta' }, `${f.months} of the last 4 months · about ${money(f.yearly, { whole: true })} a year`)),
        h('span', { class: 'num strong' }, `${money(f.amount)}/mo`),
        h('button', {
          type: 'button',
          class: 'btn btn-sm',
          onclick: () => billDialog(ctx, null, {
            name: f.name,
            amount: f.amount,
            dueDay: Math.min(28, f.day || 1),
            categoryId: f.categoryId === 'other' ? 'subscriptions' : f.categoryId,
          }),
        }, 'Add as bill'))))) : null);
}

export { billDialog, incomeDialog };

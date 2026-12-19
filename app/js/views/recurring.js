import { h, icon, modal, field, input, moneyInput, select, checkbox, errorText, toast, downloadFile } from '../dom.js';
import { money, parseMoney, centsToInput, dateLabel, monthName } from '../format.js';
import {
  toMonthly, recurringIncome, fixedBills, monthOf, detectRecurringCharges, payDates, hasPaySchedule, addDays,
  twiceMonthlyDays, billPayment, addMonths, paydaysFor, recordPayArrival, arrivalsAfterScheduleChange,
} from '../finance.js';
import { categoryName, categoryOptions, uid, applyEdits } from '../store.js';
import {
  cardWithActions, stat, empty, addButton, iconButton, FREQUENCY_OPTIONS, frequencyLabel, DAY_OPTIONS,
  MONTH_OPTIONS, ordinal, learnedTexts,
} from './common.js';
import { calendarEntries, calendarFile } from '../calendar.js';
import { markBillPaid, markBillUnpaid } from './activity.js';

const PAYDAY_OPTIONS = [['0', 'Not set'], ...DAY_OPTIONS.map(([v, label]) => [v, v === '31' ? '31st (or the last day)' : label])];
const BY_DAY = new Set(['monthly', 'semimonthly']);

/** The next payday after today, e.g. "Tue, 15 Dec", or '' when not set. */
export function nextPayLabel(income, today) {
  const [next] = paydaysFor(income, addDays(today, 1), addDays(today, 400));
  return next ? dateLabel(next, { weekday: true }) : '';
}

/**
 * Pay came before payday (the 13th instead of the 15th): record the day, so the pay
 * period starts then and runs to the next payday.
 */
export function payArrivedDialog(ctx, incomeId, due) {
  const income = ctx.data.incomes.find((i) => i.id === incomeId);
  if (!income) return;
  const earliest = addDays(due, -10);
  const latest = ctx.today < due ? ctx.today : due;
  const date = input({ type: 'date', required: true, value: latest, min: earliest, max: latest, 'aria-label': 'Day the pay arrived' });
  const error = errorText();
  const form = h('form', { class: 'stack', novalidate: true },
    h('p', {}, `Your ${income.name} pay is due ${dateLabel(due, { weekday: true })}. If it has already come, the money until payday is counted from that day until your next payday.`),
    field('It arrived on', date),
    error,
    h('div', { class: 'modal-actions' },
      h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Cancel'),
      h('button', { type: 'submit', class: 'btn btn-primary' }, 'Pay arrived')));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date.value) || date.value < earliest || date.value > latest) {
      error.textContent = `Choose a day from ${dateLabel(earliest)} to ${dateLabel(latest)}.`;
      return;
    }
    const before = structuredClone(income.arrivals || []);
    ctx.update((d) => {
      const target = d.incomes.find((i) => i.id === incomeId);
      if (target) recordPayArrival(target, due, date.value);
    });
    dlg.close();
    toast(`${income.name} pay recorded for ${dateLabel(date.value)}.`, 'info', 0, {
      label: 'Undo',
      run: () => ctx.update((d) => { const target = d.incomes.find((i) => i.id === incomeId); if (target) target.arrivals = before; }),
    });
  });
  const dlg = modal('Pay arrived', form);
}

/**
 * A new payday (a new job, or the employer moves it). Asks for the first pay on the new
 * day and the last on the old one, so the month you switch is one longer pay period.
 * Early pay keeps working the same way on the new day.
 */
export function changePaydayDialog(ctx, incomeId) {
  const income = ctx.data.incomes.find((i) => i.id === incomeId);
  if (!income) return;
  if (!BY_DAY.has(income.frequency) || !income.payDay) { incomeDialog(ctx, income); return; }
  const { today } = ctx;
  const payDay = select(DAY_OPTIONS, String(income.payDay));
  const payEarly = checkbox('If payday is a Saturday or Sunday, I\'m paid the Friday before', income.payEarly !== false);
  const amount = moneyInput({ value: centsToInput(income.amount) });
  const first = select([]);
  const last = select([]);
  const firstField = field('First pay on the new day', first);
  const lastField = field('Last pay on the old day', last, 'Your pay period runs from this one until the first pay on the new day.');
  const preview = h('p', { class: 'field-hint' });
  const newSchedule = () => ({ ...income, payDay: Number(payDay.value), payEarly: payEarly.box.checked, since: '', arrivals: [] });
  const refresh = () => {
    const keepFirst = first.value;
    const firsts = payDates(newSchedule(), addDays(today, 1), addDays(today, 100)).slice(0, 3);
    first.replaceChildren(...firsts.map((d) => h('option', { value: d }, dateLabel(d, { weekday: true, year: true }))));
    if (firsts.includes(keepFirst)) first.value = keepFirst;
    const keepLast = last.value;
    const lasts = paydaysFor(income, addDays(today, -45), first.value || addDays(today, 100)).reverse();
    last.replaceChildren(...lasts.map((d) => h('option', { value: d }, dateLabel(d, { weekday: true, year: true }))));
    if (lasts.includes(keepLast)) last.value = keepLast;
    preview.textContent = first.value && last.value
      ? `Pay period: ${dateLabel(last.value)} to ${dateLabel(first.value)}, then the ${ordinal(Number(payDay.value))} to the ${ordinal(Number(payDay.value))}.`
      : '';
  };
  for (const el of [payDay, payEarly.box, first]) el.addEventListener('change', refresh);
  refresh();
  const error = errorText();
  const form = h('form', { class: 'stack', novalidate: true },
    h('div', { class: 'form-grid' },
      field('New payday', payDay, 'The latest day the pay comes. Pay that comes earlier is counted from the day it arrives.'),
      field('Take-home amount', amount, 'Change it if your new pay is different.'),
      firstField,
      lastField),
    payEarly.el,
    preview,
    error,
    h('div', { class: 'modal-actions' },
      h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Cancel'),
      h('button', { type: 'submit', class: 'btn btn-primary' }, 'Change payday')));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const cents = parseMoney(amount.value);
    if (!cents || cents <= 0) { error.textContent = 'Enter an amount greater than zero.'; return; }
    if (!first.value || !last.value) { error.textContent = 'Choose the first pay on the new day and the last on the old one.'; return; }
    const arrivals = arrivalsAfterScheduleChange(income, today, last.value);
    const since = first.value;
    const changes = { payDay: Number(payDay.value), payEarly: payEarly.box.checked, amount: cents, since, arrivals };
    ctx.update((d) => {
      const target = d.incomes.find((i) => i.id === incomeId);
      if (target) Object.assign(target, changes);
    });
    dlg.close();
    toast(`Payday changed to the ${ordinal(changes.payDay)}, from ${dateLabel(since)}.`);
  });
  const dlg = modal('Change payday', form);
}

function incomeDialog(ctx, existing) {
  const item = existing || { name: '', amount: null, frequency: 'monthly', payDay: 0, payDate: '', payEarly: true };
  const before = existing ? structuredClone(existing) : null; // to save only what the user changes
  const name = input({ name: 'name', required: true, maxlength: 60, placeholder: 'e.g. Paycheck', value: item.name });
  const amount = moneyInput({ name: 'amount', required: true, value: item.amount != null ? centsToInput(item.amount) : '' });
  const frequency = select(FREQUENCY_OPTIONS, item.frequency);
  const payDay = select(PAYDAY_OPTIONS, String(item.payDay || 0));
  const payDate = input({ type: 'date', value: item.payDate || '' });
  const payEarly = checkbox('If payday is a Saturday or Sunday, I\'m paid the Friday before', item.payEarly !== false);
  const payDayField = field('Payday', payDay, 'The latest day your pay arrives. If it comes earlier, tap "Pay arrived" on the dashboard.');
  const payDateField = field('A recent or coming payday', payDate, 'Every payday after it is worked out from this.');
  const preview = h('p', { class: 'field-hint' });
  const current = () => ({
    frequency: frequency.value,
    payDay: Number(payDay.value),
    payDate: /^\d{4}-\d{2}-\d{2}$/.test(payDate.value) ? payDate.value : '',
    payEarly: payEarly.box.checked,
  });
  const updatePreview = () => {
    const byDay = BY_DAY.has(frequency.value);
    payDayField.hidden = !byDay;
    payDateField.hidden = byDay;
    payEarly.el.hidden = frequency.value === 'weekly' || frequency.value === 'biweekly';
    const cents = parseMoney(amount.value);
    const schedule = current();
    const parts = [];
    if (cents > 0) parts.push(`About ${money(toMonthly(cents, frequency.value))} a month.`);
    if (frequency.value === 'semimonthly' && schedule.payDay) {
      const [a, b] = twiceMonthlyDays(schedule.payDay);
      parts.push(`Paid on the ${ordinal(a)} and ${ordinal(b)}.`);
    }
    const next = nextPayLabel(schedule, ctx.today);
    parts.push(next ? `Next payday: ${next}.` : 'Add your payday to see how much you can spend each day until it.');
    preview.textContent = parts.join(' ');
  };
  for (const el of [amount, payDate]) el.addEventListener('input', updatePreview);
  for (const el of [frequency, payDay, payDate, payEarly.box]) el.addEventListener('change', updatePreview);
  updatePreview();
  const error = errorText();
  const form = h('form', { class: 'stack', novalidate: true },
    h('div', { class: 'form-grid' },
      h('div', { class: 'full' }, field('Name', name)),
      field('Take-home amount', amount, 'What lands in your account, after taxes.'),
      field('How often', frequency),
      payDayField,
      payDateField),
    payEarly.el,
    existing && BY_DAY.has(existing.frequency) && existing.payDay
      ? h('button', { type: 'button', class: 'link-btn', onclick: () => { dlg.close(); changePaydayDialog(ctx, existing.id); } },
        'New job or new payday? Change it here, so the switch month counts right')
      : null,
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
    const schedule = current();
    const record = {
      id: existing?.id || uid(),
      name: name.value.trim(),
      amount: cents,
      frequency: schedule.frequency,
      payDay: schedule.payDay,
      payDate: schedule.payDate,
      payEarly: schedule.payEarly,
    };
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
  const aliases = [...(item.aliases || [])];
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
    learnedTexts(aliases),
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
      payments: existing?.payments || [],
      aliases,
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
  const nextKey = addMonths(key, 1); // a bill paid ahead for next month shows here too

  const incomeCard = cardWithActions('Income', 'Regular take-home pay. One-off income goes in Transactions.',
    addButton('Add income', () => incomeDialog(ctx), false),
    data.incomes.length
      ? h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
        h('thead', {}, h('tr', {}, h('th', 'Source'), h('th', 'How often'), h('th', 'Next payday'), h('th', { class: 'r' }, 'Amount'), h('th', { class: 'r' }, 'Per month'), h('th', ''))),
        h('tbody', {}, data.incomes.map((i) => h('tr', { class: 'clickable', onclick: () => incomeDialog(ctx, i) },
          h('td', { class: 'strong' }, i.name),
          h('td', { class: 'muted' }, frequencyLabel(i.frequency)),
          h('td', { class: 'nowrap' }, hasPaySchedule(i)
            ? nextPayLabel(i, today)
            : h('span', { class: 'link-text' }, 'Set payday')),
          h('td', { class: 'r' }, money(i.amount)),
          h('td', { class: 'r strong' }, money(toMonthly(i.amount, i.frequency))),
          h('td', { class: 'actions' }, iconButton('edit', `Edit ${i.name}`, (e) => { e.stopPropagation(); incomeDialog(ctx, i); }))))),
        h('tfoot', {}, h('tr', {}, h('td', { colspan: 4 }, 'Total monthly income'), h('td', { class: 'r' }, money(income)), h('td', ''))))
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
          const payment = billPayment(b, key);
          const paidBox = h('input', {
            type: 'checkbox',
            checked: Boolean(payment),
            'aria-label': `${b.name} paid this month`,
            onclick: (e) => e.stopPropagation(),
            onchange: (e) => (e.target.checked ? markBillPaid(ctx, b.id, key) : markBillUnpaid(ctx, b.id, key)),
          });
          return h('tr', { class: 'clickable', onclick: () => billDialog(ctx, b) },
            h('td', {}, h('span', { class: 'strong' }, b.name), b.autopay ? h('span', { class: 'badge', style: { marginLeft: '6px' } }, 'Autopay') : null),
            h('td', { class: 'muted' }, categoryName(data, b.categoryId)),
            h('td', { class: 'muted nowrap' }, dueText(b)),
            h('td', { class: 'r' }, money(b.amount)),
            h('td', { class: 'r strong' }, money(toMonthly(b.amount, b.frequency))),
            h('td', {}, h('label', { class: 'paid-cell', onclick: (e) => e.stopPropagation() }, paidBox,
              payment && payment.amount !== b.amount && b.frequency === 'monthly' ? h('span', { class: 'small muted' }, money(payment.amount)) : null,
              b.paid[nextKey] ? h('span', { class: 'badge badge-good' }, `${monthName(nextKey)} paid`) : null)),
            h('td', { class: 'actions' }, iconButton('edit', `Edit ${b.name}`, (e) => { e.stopPropagation(); billDialog(ctx, b); })));
        })),
        h('tfoot', {}, h('tr', {}, h('td', { colspan: 4 }, 'Total per month'), h('td', { class: 'r' }, money(bills)), h('td', { colspan: 2 }, '')))))
      : empty('Add the bills that cost the same every month (or every year).', 'Add bill', () => billDialog(ctx)));

  const reminders = data.bills.length || data.incomes.some(hasPaySchedule)
    ? h('div', { class: 'row between' },
      h('p', { class: 'small muted', style: { maxWidth: '52ch' } }, 'Put your bills, debt payments and paydays in your phone\'s calendar, with a reminder the day before each bill.'),
      h('button', { type: 'button', class: 'btn', onclick: () => exportCalendar(ctx) }, icon('calendar'), 'Add to calendar'))
    : null;
  return h('div', { class: 'stack-lg' },
    h('div', { class: 'kpis' },
      stat('Monthly income', money(income), 'After taxes'),
      stat('Fixed bills', money(bills), income ? `${Math.round((bills / income) * 100)}% of income` : 'Per month, on average'),
      stat('Left for everything else', money(income - bills), 'Debt, savings and day-to-day spending', income - bills < 0 ? 'neg' : '')),
    reminders,
    incomeCard,
    billsCard,
    subscriptionsCard(ctx));
}

/** Downloads bills, debt payments and paydays as a calendar file (opening it adds them). */
function exportCalendar(ctx) {
  const entries = calendarEntries(ctx.data, ctx.today, { money: (cents) => money(cents, { whole: true }) });
  if (!entries.length) {
    toast('Add a bill with a due day, or your payday, first.');
    return;
  }
  const stamp = `${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`;
  downloadFile('budget-vault-bills.ics', calendarFile(entries, stamp), 'text/calendar');
  toast('Open the file to add it to your calendar. It isn\'t encrypted: your calendar will hold these names and amounts.', 'info', 7000);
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

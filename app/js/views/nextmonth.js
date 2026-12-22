import { h, icon, select, toast, confirmDialog } from '../dom.js';
import { money, monthName, monthLabel, dateLabel } from '../format.js';
import { forecastNextMonth, NEXT_MONTH_BASES } from '../finance.js';
import { categoryName } from '../store.js';
import { card, stat, callout, DISCLAIMER } from './common.js';

let chosenBasis = null; // what the user picked this visit; null follows the default

const whole = (cents) => money(cents, { whole: true });

/** "1 250 kr less than Dec", or "About the same as Dec". */
function change(now, before, month) {
  const diff = now - before;
  if (Math.abs(diff) < Math.max(100_00, Math.abs(before) * 0.02)) return `About the same as ${month}`;
  return `${whole(Math.abs(diff))} ${diff > 0 ? 'more' : 'less'} than ${month}`;
}

export function nextMonthView(ctx) {
  const { data, today } = ctx;
  const f = forecastNextMonth(data, today, { basis: chosenBasis });
  const next = monthName(f.key, { short: false });
  const basisMonth = monthName(f.basisKey, { short: false });
  const basisShort = f.basis === 'avg3' ? 'Average' : f.basis === 'current' ? `${monthName(f.basisKey)} so far` : monthName(f.basisKey);

  const optionLabels = {
    last: `Last month (${monthName(f.lastKey, { short: false })})`,
    current: `This month so far (${monthName(f.currentKey, { short: false })})`,
    avg3: NEXT_MONTH_BASES.avg3,
  };
  const options = Object.keys(NEXT_MONTH_BASES).filter((id) => id !== 'current' || f.canProject).map((id) => [id, optionLabels[id]]);
  const basisSelect = select(options, f.basis, { 'aria-label': 'Base spending on', style: { width: 'auto' } });
  basisSelect.addEventListener('change', () => { chosenBasis = basisSelect.value; ctx.rerender(); });

  const basisNote = {
    last: `Spending in each category is what you spent in ${basisMonth}.`,
    current: `Spending in each category is ${basisMonth} so far, scaled up to the whole month.`,
    avg3: `Spending in each category is your average over the last ${f.basisMonths === 1 ? 'month' : `${f.basisMonths} months`}.`,
  }[f.basis];

  const header = h('section', { class: 'card' },
    h('div', { class: 'card-head' },
      h('div', {},
        h('h2', `Forecast for ${monthLabel(f.key)}`),
        h('p', { class: 'sub' }, `${basisNote} Income, bills, debt payments and savings are what's due in ${next}, and trips you've planned replace that category's usual spending.`)),
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Base spending on'), basisSelect)));

  const committed = f.billTotal + f.debt + f.savings;
  const kpis = h('div', { class: 'kpis' },
    stat('Coming in', whole(f.income), f.eventIncome ? `Includes ${whole(f.eventIncome)} planned extra` : change(f.income, f.previous.income, monthName(f.previous.key))),
    stat('Bills, debt & savings', whole(committed), change(committed, f.previous.bills + f.previous.debt + f.previous.savings, monthName(f.previous.key))),
    stat('Day-to-day spending', whole(f.spending), `${change(f.spending, f.previous.spending, monthName(f.previous.key))}${f.basis === 'current' ? ' at this pace' : ''}`),
    stat('Left over', whole(f.leftover), f.leftover > 0 ? `About ${whole(f.perDay)} a day to spare` : 'Spending more than comes in', f.leftover < 0 ? 'neg' : ''));

  const overBudget = f.rows.filter((r) => r.budget && r.forecast > r.budget);
  const verdict = !f.hasHistory && !f.events.length
    ? callout('info', `No spending recorded for ${f.basis === 'avg3' ? 'the last 3 months' : basisMonth} yet`,
      'Add transactions or import a bank file, and the forecast fills in your day-to-day spending.')
    : f.leftover < 0
      ? callout('warning', `${next} looks ${whole(-f.leftover)} short`,
        'Trim the biggest categories below, move money from savings this month, or put off a planned purchase.')
      : callout('good', `${next} is covered`, `You should have about ${whole(f.leftover)} left at the end of the month.`
        + (f.leftover < f.previous.leftover - 100 ? ` That's ${whole(f.previous.leftover - f.leftover)} less than ${monthName(f.previous.key)}.` : ''));

  // ---- What changes from the month before ----
  const changes = [
    ...f.bills.filter((b) => b.occasional).map((b) => `${b.name} (${whole(b.amount)}) is due in ${next}.`),
    ...f.events.map((e) => (e.type === 'income' ? `${e.name} brings in ${whole(e.amount)}.` : `${e.name}: ${whole(e.amount)} planned for ${categoryName(data, e.categoryId)}.`)),
    ...f.incomes.filter((i) => i.paydays.length > 1).map((i) => `${i.name} pays ${i.paydays.length} times in ${next}.`),
    ...overBudget.map((r) => `${categoryName(data, r.id)} is heading ${whole(r.forecast - r.budget)} over its ${whole(r.budget)} budget.`),
  ];

  // ---- Coming in / going out ----
  const line = (name, detail, amount, extra) => h('li', { class: 'forecast-line' },
    h('div', {}, h('span', { class: 'strong' }, name), extra || null, detail ? h('div', { class: 'tiny muted' }, detail) : null),
    h('span', { class: 'num' }, whole(amount)));
  const incomeList = h('ul', { class: 'forecast-list' },
    f.incomes.map((i) => line(i.name, i.paydays.length ? `Paid ${i.paydays.map((d) => dateLabel(d, { weekday: true })).join(', ')}` : 'No payday set, counted as a monthly amount', i.amount)),
    f.events.filter((e) => e.type === 'income').map((e) => line(e.name, 'Planned', e.amount)),
    f.income ? null : h('li', { class: 'muted small' }, `No income due in ${next}.`));
  const subtotal = (label, amount) => h('li', { class: 'forecast-line forecast-subtotal' },
    h('span', {}, label), h('span', { class: 'num' }, whole(amount)));
  const group = (title, items, total) => (items.length ? [
    h('li', { class: 'forecast-group' }, title),
    ...items,
    subtotal(`Total ${title.toLowerCase()}`, total),
  ] : []);
  const outList = h('ul', { class: 'forecast-list' },
    group('Bills', f.bills.map((b) => line(b.name, null, b.amount, b.occasional ? h('span', { class: 'badge badge-accent', style: { marginLeft: '6px' } }, 'Due this month') : null)), f.billTotal),
    group('Debt payments', f.debts.map((d) => line(d.name, 'Minimum payment', d.amount)), f.debt),
    f.savings ? group('Savings', [line('Savings goals', 'Planned monthly amounts', f.savings)], f.savings) : null,
    committed ? h('li', { class: 'forecast-line forecast-total' },
      h('span', {}, `To pay out in ${next}`), h('span', { class: 'num' }, whole(committed))) : null,
    committed ? null : h('li', { class: 'muted small' }, 'No bills, debts or savings set up.'));

  // ---- Going out: the totals of the sections below, so the two always agree ----
  const goingOut = committed + f.spending;
  const goingOutList = h('ul', { class: 'forecast-list' },
    line('Bills', `${f.bills.length} due in ${next}`, f.billTotal),
    line('Debt payments', f.debts.length ? 'Minimum payments' : 'No debts to pay', f.debt),
    f.savings ? line('Savings', 'Planned for your goals', f.savings) : null,
    line('Day-to-day spending', 'Forecast by category', f.spending),
    h('li', { class: 'forecast-line forecast-total' }, h('span', {}, 'Total going out'), h('span', { class: 'num' }, whole(goingOut))),
    h('li', { class: 'forecast-line forecast-subtotal' },
      h('span', {}, 'Left over'), h('span', { class: ['num', f.leftover < 0 ? 'neg' : 'pos'] }, whole(f.income - goingOut))));

  // ---- Spending by category ----
  const table = f.rows.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
    h('thead', {}, h('tr', {}, h('th', 'Category'), h('th', { class: 'r' }, basisShort), h('th', { class: 'r' }, monthName(f.key)), h('th', { class: 'r' }, 'Budget'))),
    h('tbody', {}, f.rows.map((r) => {
      const trips = f.events.filter((e) => e.type !== 'income' && e.categoryId === r.id).map((e) => e.name);
      return h('tr', {},
        h('td', {}, h('div', { class: 'strong' }, categoryName(data, r.id)),
          trips.length ? h('div', { class: 'tiny muted' }, `Planned: ${trips.join(', ')}`) : null),
        h('td', { class: 'r muted' }, whole(r.before)),
        h('td', { class: 'r strong' }, whole(r.forecast)),
        h('td', { class: 'r' }, r.budget
          ? h('span', { class: r.forecast > r.budget ? 'neg' : 'muted' }, whole(r.budget))
          : h('span', { class: 'muted' }, '—')));
    })),
    h('tfoot', {}, h('tr', {}, h('td', 'Total'), h('td', { class: 'r' }, whole(f.rows.reduce((a, r) => a + r.before, 0))),
      h('td', { class: 'r' }, whole(f.spending)), h('td', '')))))
    : h('p', { class: 'muted small' }, 'No day-to-day spending to go on yet.');

  const useAsBudgets = async () => {
    const ok = await confirmDialog({
      title: `Use ${next}'s forecast as your budgets?`,
      message: 'Each category in the forecast gets a monthly budget of its forecast amount, rounded up. Planned trips are left out, so a one-off doesn\'t become your monthly budget. Categories not in the forecast keep their budgets.',
      confirmLabel: 'Set budgets',
    });
    if (!ok) return;
    ctx.update((d) => {
      for (const r of f.rows) {
        const amount = r.planned ? r.before : r.forecast;
        if (amount > 0) d.budgets[r.id] = Math.ceil(amount / 100) * 100;
      }
    });
    toast(`Budgets set from ${next}'s forecast.`);
  };

  return h('div', { class: 'stack-lg' },
    header,
    kpis,
    verdict,
    changes.length ? card(`What's different in ${next}`, null, h('ul', { class: 'forecast-changes' }, changes.map((c) => h('li', c)))) : null,
    h('div', { class: 'grid-2' },
      h('div', { class: 'stack-lg' },
        card('Coming in', `${whole(f.income)} in ${next}`, incomeList),
        card('Going out', `${whole(goingOut)} in ${next}`, goingOutList)),
      card('Bills, debt & savings', `${whole(committed)} in ${next}`, outList)),
    card('Day-to-day spending by category', `${whole(f.spending)} forecast for ${next}. Red budgets are ones the forecast goes over.`, table,
      f.rows.length ? h('div', { class: 'row', style: { marginTop: '14px' } },
        h('button', { type: 'button', class: 'btn', onclick: useAsBudgets }, icon('pie'), 'Use as my monthly budgets'),
        h('a', { class: 'btn', href: '#/events' }, icon('plane'), 'Plan a trip or purchase')) : null),
    h('p', { class: 'small muted' }, DISCLAIMER));
}

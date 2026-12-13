import { h, icon } from '../dom.js';
import { money, monthLabel, dateLabel, plural } from '../format.js';
import {
  monthSummary, spendingByCategory, categoryAverages, addMonths, monthOf, upcomingPayments,
  budgetRows, debtStats, insights, upcomingEvents, monthlySetAside,
} from '../finance.js';
import { categoryName } from '../store.js';
import { barList, flowBar } from '../charts.js';
import { card, cardWithActions, stat, callout, meter, empty, currencySelect } from './common.js';
import { transactionDialog } from './transactions.js';
import { recordPaymentDialog } from './debts.js';

function gettingStarted(ctx) {
  const { data, go } = ctx;
  const steps = [
    { done: data.incomes.length > 0, title: 'Add your income', text: 'Your take-home pay', route: 'recurring' },
    { done: data.bills.length > 0, title: 'Add fixed bills', text: 'Rent, insurance, subscriptions', route: 'recurring' },
    { done: data.debts.length > 0, title: 'Add your debts', text: 'Cards and loans (if any)', route: 'debts' },
    { done: data.transactions.length > 0, title: 'Track spending', text: 'Add or import transactions', route: 'transactions' },
    { done: Object.keys(data.budgets).length > 0, title: 'Set budgets', text: 'Limits for each category', route: 'budgets' },
  ];
  if (steps.filter((s) => s.done).length >= 4) return null;
  return card('Get started', 'A few minutes of setup and your dashboard fills in.',
    h('label', { class: 'row', style: { marginBottom: '14px' } },
      h('span', { class: 'strong' }, 'Your currency'),
      currencySelect(ctx),
      h('span', { class: 'small muted' }, 'You can change this anytime in Settings.')),
    h('div', { class: 'checklist' }, steps.map((s) => h('a', {
      href: `#/${s.route}`,
      class: s.done ? 'done' : '',
      onclick: (e) => { e.preventDefault(); go(s.route); },
    },
    h('span', { class: 'tick' }, s.done ? icon('check') : ''),
    h('span', {}, h('strong', s.title), h('br'), h('span', { class: 'muted small' }, s.text))))));
}

export function dashboardView(ctx) {
  const { data, month, today } = ctx;
  const s = monthSummary(data, month, today);
  const label = monthLabel(month);

  // ---- Hero: what's left this month ----
  let sub;
  if (s.isCurrent) {
    sub = s.leftover >= 0
      ? `About ${money(s.safePerDay)} a day for the next ${plural(s.daysLeft, 'day')}.`
      : 'You\'ve spent more than this month\'s income allows.';
  } else if (s.isPast) sub = `Final for ${label}.`;
  else sub = 'Planned - nothing spent yet.';

  const segments = [
    { label: 'Fixed bills', value: s.bills, cls: 's1' },
    { label: 'Debt payments', value: s.debt, cls: 's2' },
    { label: 'Savings', value: s.savings, cls: 's3' },
    { label: 'Spent', value: s.spending, cls: 's4' },
    s.leftover >= 0
      ? { label: 'Left over', value: s.leftover, cls: 's-context' }
      : { label: 'Over by', value: -s.leftover, cls: 's-critical', valueClass: 'neg' },
  ];
  const hero = h('section', { class: 'card' },
    h('div', { class: 'hero' },
      h('div', {},
        h('div', { class: 'hero-label' }, `Left over in ${label}`),
        h('div', { class: ['hero-value', s.leftover < 0 && 'neg'] }, money(s.leftover)),
        h('p', { class: 'muted' }, sub),
        h('div', { class: 'row', style: { marginTop: '14px' } },
          h('button', { type: 'button', class: 'btn btn-primary', onclick: () => transactionDialog(ctx) }, icon('plus'), 'Add expense'))),
      h('div', {},
        h('p', { class: 'small ink-2', style: { marginBottom: '10px' } }, `Where your ${money(s.income)} of income goes`),
        flowBar(segments, { format: (v) => money(v), total: s.income }))));

  // ---- KPI row ----
  const avg = categoryAverages(data.transactions, { endMonth: addMonths(monthOf(today), -1), months: 3 });
  const debts = debtStats(data.debts);
  const kpis = h('div', { class: 'kpis' },
    stat('Income', money(s.income), s.extraIncome ? `Includes ${money(s.extraIncome)} one-off income` : 'Take-home pay'),
    stat('Spent so far', money(s.spending), avg.months ? `${money(avg.total)} a month on average` : 'Day-to-day spending'),
    s.hasProjection
      ? stat('At this pace', money(s.projectedLeftover), 'Projected left over at month end', s.projectedLeftover < 0 ? 'neg' : '')
      : stat('Committed', money(s.committed), 'Bills, debt payments and savings'),
    stat('Total debt', money(debts.totalBalance), debts.count ? `${plural(debts.count, 'debt')} · ${money(debts.monthlyInterest)}/mo interest` : 'No debts added'));

  // ---- Spending by category ----
  const spent = Object.entries(spendingByCategory(data.transactions, month))
    .filter(([, v]) => v > 0)
    .sort((a, b) => b[1] - a[1]);
  const top = spent.slice(0, 6).map(([id, value]) => ({ name: categoryName(data, id), value }));
  const rest = spent.slice(6).reduce((total, [, v]) => total + v, 0);
  if (rest > 0) top.push({ name: 'Everything else', value: rest });
  const spendingCard = cardWithActions('Spending by category', label,
    h('a', { class: 'btn btn-sm', href: '#/transactions' }, 'All transactions'),
    top.length ? barList(top, { format: (v) => money(v, { whole: true }) })
      : empty('No spending recorded for this month yet.', 'Add expense', () => transactionDialog(ctx)));

  // ---- Upcoming bills ----
  const upcoming = s.isCurrent ? upcomingPayments(data, today, 14) : [];
  const billsCard = cardWithActions('Upcoming bills', 'Due in the next 14 days',
    h('a', { class: 'btn btn-sm', href: '#/recurring' }, 'Manage'),
    !s.isCurrent ? h('p', { class: 'muted small' }, 'Switch to this month to see upcoming bills.')
      : upcoming.length === 0 ? h('p', { class: 'muted small' }, 'Nothing due in the next two weeks.')
        : h('div', { class: 'list' }, upcoming.slice(0, 8).map((item) => h('div', { class: 'list-item' },
          h('div', { class: 'grow' },
            h('div', { class: 'title' }, item.name),
            h('div', { class: 'meta' }, item.overdue ? `Was due ${dateLabel(item.date)}` : `Due ${dateLabel(item.date, { weekday: true })}`,
              item.autopay ? ' · Autopay' : '')),
          h('span', { class: 'num strong' }, money(item.amount)),
          item.paid
            ? h('span', { class: 'badge badge-good' }, icon('check'), 'Paid')
            : item.kind === 'bill'
              ? h('button', {
                type: 'button',
                class: 'btn btn-sm',
                onclick: () => ctx.update((d) => {
                  const bill = d.bills.find((b) => b.id === item.id);
                  if (bill) bill.paid[monthOf(item.date)] = true;
                }),
              }, 'Mark paid')
              : h('button', {
                type: 'button',
                class: 'btn btn-sm',
                onclick: () => recordPaymentDialog(ctx, item.id),
              }, 'Record payment')))));

  // ---- Budgets ----
  const rows = budgetRows(data, month, today).filter((r) => r.budget > 0)
    .sort((a, b) => b.spent / b.budget - a.spent / a.budget);
  const budgetsCard = cardWithActions('Budgets', label,
    h('a', { class: 'btn btn-sm', href: '#/budgets' }, rows.length ? 'Edit' : 'Set budgets'),
    rows.length
      ? h('div', {}, rows.slice(0, 6).map((r) => h('div', { class: 'budget-row' },
        h('div', { class: 'row between' },
          h('span', { class: 'strong' }, r.category.name),
          h('span', { class: 'small num' }, `${money(r.spent, { whole: true })} of ${money(r.budget, { whole: true })}`)),
        meter(r.spent / r.budget),
        r.spent > r.budget ? h('span', { class: 'small neg' }, `${money(r.spent - r.budget)} over budget`) : null)))
      : h('p', { class: 'muted small' }, 'Set a monthly limit for categories like groceries or dining out to see your progress here.'));

  // ---- Insights ----
  const notes = s.isCurrent ? insights(data, today, { money, date: (iso) => dateLabel(iso) }) : [];
  const insightsCard = notes.length
    ? card('Insights', 'Things worth a look this month', h('div', { class: 'stack' }, notes.slice(0, 6).map((n) => callout(n.level, n.title, n.detail))))
    : null;

  // ---- Trips, holidays and extra income coming up ----
  const seen = new Set();
  const coming = upcomingEvents(data, today, 12).filter((u) => !seen.has(u.event.id) && seen.add(u.event.id)).slice(0, 4);
  const setAside = monthlySetAside(data, today);
  const eventsCard = cardWithActions('Coming up', coming.length ? `Set aside ${money(setAside, { whole: true })} a month to be ready` : 'Trips, holidays and extra income',
    h('a', { class: 'btn btn-sm', href: '#/events' }, coming.length ? 'Plan more' : 'Plan'),
    coming.length
      ? h('div', { class: 'list' }, coming.map((u) => h('div', { class: 'list-item' },
        h('div', { class: 'grow' },
          h('div', { class: 'title' }, u.event.name),
          h('div', { class: 'meta' }, u.monthsAway === 0 ? `${monthLabel(u.key)} - this month` : `${monthLabel(u.key)} - in ${plural(u.monthsAway, 'month')}`)),
        h('span', { class: ['num', 'strong', u.event.type === 'income' ? 'pos' : ''] }, `${u.event.type === 'income' ? '+' : ''}${money(u.event.amount, { whole: true })}`))))
      : h('p', { class: 'muted small' }, 'Add your next trip, Christmas, or holiday pay so the expensive months never surprise you.'));

  return h('div', { class: 'stack-lg' },
    gettingStarted(ctx),
    hero,
    kpis,
    insightsCard,
    h('div', { class: 'grid-2' }, spendingCard, billsCard),
    h('div', { class: 'grid-2' }, budgetsCard, eventsCard));
}

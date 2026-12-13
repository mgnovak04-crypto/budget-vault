import { h, icon, select } from '../dom.js';
import { money, moneyCompact, monthLabel, monthName, percent, plural } from '../format.js';
import {
  monthOf, addMonths, monthsEnding, monthTotals, categoryAverages, averageExtraIncome, recurringIncome,
  fixedBills, debtStats, needsWantsSavings, yearReview, savingsFor, healthCheck,
} from '../finance.js';
import { categoryName } from '../store.js';
import { columnChart, flowBar } from '../charts.js';
import { card, stat } from './common.js';

let selectedYear = null;

function healthCard(ctx) {
  const checks = healthCheck(ctx.data, ctx.today);
  const done = checks.filter((c) => c.ok).length;
  return card('Financial health check', `${done} of ${checks.length} basics in place. Work down the list from the top.`,
    h('div', { class: 'list' }, checks.map((c) => h('div', { class: 'list-item', style: { alignItems: 'flex-start' } },
      h('span', { class: ['badge', c.ok ? 'badge-good' : 'badge-warning'], style: { marginTop: '2px' } }, icon(c.ok ? 'check' : 'alert'), c.ok ? 'Done' : 'To do'),
      h('div', { class: 'grow' }, h('div', { class: 'title' }, c.label), h('div', { class: 'meta' }, c.detail))))));
}

export function reportsView(ctx) {
  const { data, today } = ctx;
  const current = monthOf(today);
  const lastMonth = addMonths(current, -1);

  if (!data.transactions.length) {
    return h('div', { class: 'stack-lg' },
      healthCard(ctx),
      card('Reports & averages', null, h('p', { class: 'muted' },
        'Once you add or import some transactions, this page shows your monthly averages by category, trends over the last year, and a year-in-review you can use to plan next year.')));
  }

  // ---- Last 12 months ----
  const months = monthsEnding(current, 12);
  const avg12 = categoryAverages(data.transactions, { endMonth: lastMonth, months: 12 });
  const points = months.map((key) => {
    const t = monthTotals(data.transactions, key);
    return {
      label: monthName(key),
      title: key === current ? `${monthLabel(key)} (so far)` : monthLabel(key),
      value: t.expense,
      dim: key === current,
      tooltip: [
        { name: 'Spending', value: money(t.expense), cls: 's1' },
        { name: 'One-off income', value: money(t.income) },
      ],
    };
  });
  const trendCard = card('Monthly spending', 'Day-to-day spending over the last 12 months (fixed bills not included). The current month is lighter because it isn\'t over yet.',
    columnChart({
      points,
      label: 'Spending per month for the last 12 months',
      format: (v) => money(v),
      compact: moneyCompact,
      reference: avg12.months >= 2 ? { value: avg12.total, label: `Avg ${money(avg12.total, { whole: true })}` } : null,
    }),
    h('details', { class: 'disclosure' },
      h('summary', 'Show as a table'),
      h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
        h('thead', {}, h('tr', {}, h('th', 'Month'), h('th', { class: 'r' }, 'Spending'), h('th', { class: 'r' }, 'One-off income'))),
        h('tbody', {}, months.map((key) => {
          const t = monthTotals(data.transactions, key);
          return h('tr', {}, h('td', {}, monthLabel(key)), h('td', { class: 'r' }, money(t.expense)), h('td', { class: 'r' }, money(t.income)));
        }))))));

  // ---- Averages by category ----
  const periods = [['Last month', 1], ['3-month avg', 3], ['6-month avg', 6], ['12-month avg', 12]]
    .map(([label, n]) => ({ label, n, result: categoryAverages(data.transactions, { endMonth: lastMonth, months: n }) }));
  const ids = new Set(periods.flatMap((p) => Object.keys(p.result.byCategory)));
  const avg3 = periods[1].result;
  const rows = [...ids].sort((a, b) => (avg3.byCategory[b] || 0) - (avg3.byCategory[a] || 0));
  const averagesCard = card('Average spending by category',
    periods[0].result.months
      ? `Complete months only, through ${monthLabel(lastMonth)}. Based on ${plural(periods[3].result.months, 'month')} of history.`
      : 'Averages appear once you have a full month of transactions.',
    periods[0].result.months
      ? h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
        h('thead', {}, h('tr', {}, h('th', 'Category'), periods.map((p) => h('th', { class: 'r' }, p.result.months < p.n && p.n > 1 ? `${p.label}*` : p.label)))),
        h('tbody', {}, rows.map((id) => h('tr', {},
          h('td', { class: 'strong' }, categoryName(data, id)),
          periods.map((p) => h('td', { class: 'r' }, p.result.byCategory[id] ? money(p.result.byCategory[id]) : '—'))))),
        h('tfoot', {}, h('tr', {}, h('td', 'Total per month'), periods.map((p) => h('td', { class: 'r' }, money(p.result.total)))))))
      : null,
    periods.some((p) => p.n > 1 && p.result.months < p.n && p.result.months > 0)
      ? h('p', { class: 'small muted', style: { marginTop: '8px' } }, '* You don\'t have that many months of history yet, so this averages the months you do have.')
      : null);

  // ---- A typical month ----
  const typicalIncome = recurringIncome(data) + averageExtraIncome(data.transactions, { endMonth: lastMonth, months: 3 });
  const bills = fixedBills(data);
  const debt = debtStats(data.debts).totalMinimum;
  const savings = savingsFor(data, current);
  const typicalLeft = typicalIncome - bills - debt - savings - avg3.total;
  const typicalCard = card('A typical month', 'Your current income, bills, debt minimums and savings plan, with spending at your 3-month average.',
    h('div', { class: 'kpis' },
      stat('Income', money(typicalIncome)),
      stat('Bills + debt minimums', money(bills + debt)),
      stat('Savings plan', money(savings)),
      stat('Average spending', money(avg3.total)),
      stat('Typically left over', money(typicalLeft), typicalLeft < 0 ? 'You usually spend more than you earn' : 'Available for goals or extra debt payments', typicalLeft < 0 ? 'neg' : '')));

  // ---- 50/30/20 check (last complete month) ----
  const split = needsWantsSavings(data, lastMonth);
  const splitCard = card(`Needs, wants & savings · ${monthLabel(lastMonth)}`,
    'A popular guideline is about 50% needs, 30% wants and 20% savings or extra debt payments. Mark each category as a need or a want in Settings.',
    split.income > 0
      ? flowBar([
        { label: `Needs ${percent(split.needsPct)} (guide 50%)`, value: split.needs, cls: 's1' },
        { label: `Wants ${percent(split.wantsPct)} (guide 30%)`, value: split.wants, cls: 's2' },
        split.savings >= 0
          ? { label: `Saved or extra debt ${percent(split.savingsPct)} (guide 20%)`, value: split.savings, cls: 's3' }
          : { label: 'Overspent', value: -split.savings, cls: 's-critical', valueClass: 'neg' },
      ], { format: (v) => money(v, { whole: true }), total: split.income })
      : h('p', { class: 'muted' }, 'Add your income to see this breakdown.'));

  // ---- Year in review ----
  const years = [...new Set(data.transactions.map((t) => Number(t.date.slice(0, 4))))].sort((a, b) => b - a);
  if (!selectedYear || !years.includes(selectedYear)) selectedYear = years[0];
  const review = yearReview(data, selectedYear, today);
  const previous = yearReview(data, selectedYear - 1, today);
  const yearSelect = select(years.map((y) => [String(y), String(y)]), String(selectedYear), { 'aria-label': 'Year', class: 'select', style: { width: 'auto' } });
  yearSelect.addEventListener('change', () => { selectedYear = Number(yearSelect.value); ctx.rerender(); });
  const categories = Object.entries(review.byCategory).sort((a, b) => b[1] - a[1]);
  const reviewCard = h('section', { class: 'card' },
    h('div', { class: 'card-head' },
      h('div', {}, h('h2', 'Year in review'), h('p', { class: 'sub' }, 'Totals for the year, and how each category compares with the year before.')),
      yearSelect),
    h('div', { class: 'kpis', style: { marginBottom: '16px' } },
      stat('Total spending', money(review.total), review.monthsCounted ? `Over ${plural(review.monthsCounted, 'month')}` : ''),
      stat('Monthly average', money(review.monthlyAverage)),
      stat('Biggest month', review.peakMonth ? monthLabel(review.peakMonth) : '—', review.peakMonth ? money(review.spending[Number(review.peakMonth.slice(5)) - 1]) : ''),
      stat('Top category', categories.length ? categoryName(data, categories[0][0]) : '—', categories.length ? money(categories[0][1]) : '')),
    categories.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
      h('thead', {}, h('tr', {}, h('th', 'Category'), h('th', { class: 'r' }, 'Total'), h('th', { class: 'r' }, 'Per month'), h('th', { class: 'r' }, 'Share'), h('th', { class: 'r' }, `vs. ${selectedYear - 1}`))),
      h('tbody', {}, categories.map(([id, total]) => {
        const before = previous.byCategory[id] || 0;
        const change = before > 0 ? total / before - 1 : null;
        return h('tr', {},
          h('td', { class: 'strong' }, categoryName(data, id)),
          h('td', { class: 'r' }, money(total)),
          h('td', { class: 'r' }, review.monthsCounted ? money(Math.round(total / review.monthsCounted)) : '—'),
          h('td', { class: 'r' }, percent(review.total ? total / review.total : 0)),
          h('td', { class: 'r' }, change === null ? h('span', { class: 'muted' }, 'new')
            : h('span', { class: change > 0.05 ? 'neg' : change < -0.05 ? 'pos' : '' }, `${change > 0 ? '+' : ''}${Math.round(change * 100)}%`)));
      })))) : null,
    h('div', { class: 'row', style: { marginTop: '14px' } },
      h('a', { class: 'btn btn-primary', href: '#/plan' }, `Use these numbers to plan ${Number(current.slice(0, 4)) + 1}`)));

  return h('div', { class: 'stack-lg' }, healthCard(ctx), trendCard, averagesCard, typicalCard, splitCard, reviewCard);
}

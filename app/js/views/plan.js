import { h, icon, input, moneyInput, select, toast, confirmDialog } from '../dom.js';
import { money, moneyCompact, parseMoney, centsToInput, monthLabel, monthName, dateLabel, percent } from '../format.js';
import { forecastYear, planVsActual, yearReview, monthlySetAside, FORECAST_METHODS } from '../finance.js';
import { categoryName } from '../store.js';
import { columnChart } from '../charts.js';
import { card, stat, callout, DISCLAIMER } from './common.js';

// Category amounts you've typed in but not saved yet, per year.
const overridesByYear = {};
let selectedYear = null;

function numberInput(value, label) {
  return input({ type: 'number', step: '0.5', min: '-20', max: '50', value: String(value), 'aria-label': label, style: { width: '96px' } });
}

export function planView(ctx) {
  const { data, today } = ctx;
  const currentYear = Number(today.slice(0, 4));
  const years = [currentYear + 1, currentYear];
  if (!years.includes(selectedYear)) selectedYear = currentYear + 1;
  const year = selectedYear;
  const saved = data.plans[year];
  if (!overridesByYear[year]) overridesByYear[year] = { ...(saved?.overrides || {}) };
  const overrides = overridesByYear[year];
  const settings = data.settings.forecast;
  const forecast = forecastYear(data, { year, ...settings, overrides }, today);
  const lastYear = yearReview(data, year - 1, today);

  // ---- Controls ----
  const yearSelect = select(years.map((y) => [String(y), String(y)]), String(year), { 'aria-label': 'Forecast year', style: { width: 'auto' } });
  yearSelect.addEventListener('change', () => { selectedYear = Number(yearSelect.value); ctx.rerender(); });
  const method = select(Object.entries(FORECAST_METHODS), settings.method, { 'aria-label': 'Base spending on' });
  const inflation = numberInput(settings.inflationPct, 'Expected price increase (%)');
  const raise = numberInput(settings.raisePct, 'Expected salary change (%)');
  const saveSettings = () => ctx.update((d) => {
    d.settings.forecast = {
      method: method.value,
      inflationPct: Math.max(-20, Math.min(50, Number(inflation.value) || 0)),
      raisePct: Math.max(-50, Math.min(100, Number(raise.value) || 0)),
    };
  });
  for (const el of [method, inflation, raise]) el.addEventListener('change', saveSettings);

  const basisNote = settings.method === 'seasonal'
    ? (forecast.monthsFromHistory
      ? `Spending for ${forecast.monthsFromHistory} of 12 months comes from the same month in ${forecast.basisYear}${forecast.monthsFromHistory < 12 ? '; the rest use your average month' : ''}.`
      : `No spending history from ${forecast.basisYear} yet, so every month uses your average.`)
    : `Spending uses your ${FORECAST_METHODS[settings.method].toLowerCase()}${forecast.averageMonths ? ` (${forecast.averageMonths} months of data)` : ''}.`;

  const header = h('section', { class: 'card' },
    h('div', { class: 'card-head' },
      h('div', {},
        h('h2', `Forecast for ${year}`),
        h('p', { class: 'sub' }, `Built from your salary today${settings.raisePct ? ` (${settings.raisePct > 0 ? '+' : ''}${settings.raisePct}%)` : ''}, your spending in ${year - 1}, your bills, goals, debt payoff plan, and the trips, holidays and extra income you've planned. ${basisNote}`),
        saved ? h('p', { class: 'sub' }, `Plan saved ${saved.createdAt ? dateLabel(saved.createdAt.slice(0, 10), { year: true }) : ''}.`) : null),
      yearSelect),
    h('div', { class: 'toolbar' },
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Base spending on'), method),
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Price increase %'), inflation),
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Salary change %'), raise),
      h('a', { class: 'btn', href: '#/events', style: { alignSelf: 'flex-end' } }, icon('plane'), 'Plan trips & holidays')));

  // ---- Summary ----
  const t = forecast.totals;
  const spendingChange = lastYear.total > 0 && lastYear.monthsCounted === 12 ? t.spending / lastYear.total - 1 : null;
  const kpis = h('div', { class: 'kpis' },
    stat('Income', money(t.income, { whole: true }), `${money(forecast.salary, { whole: true })} a month${t.income > forecast.salary * 12 ? ' + extras' : ''}`),
    stat('Day-to-day spending', money(t.spending, { whole: true }), spendingChange === null ? 'Including planned trips'
      : `${spendingChange >= 0 ? '+' : ''}${percent(spendingChange)} vs ${year - 1}${year - 1 === currentYear ? ' so far' : ''}`),
    stat('Bills, debt & savings', money(t.bills + t.debt + t.savings, { whole: true }), 'Bills in the months they are due'),
    stat('Left over for the year', money(t.leftover, { whole: true }), `About ${money(Math.round(t.leftover / 12), { whole: true })} a month`, t.leftover < 0 ? 'neg' : ''));

  const tight = forecast.months.filter((m) => m.leftover < 0);
  const setAside = monthlySetAside(data, today);
  const warning = tight.length
    ? callout('warning', `${tight.length === 1 ? '1 month looks' : `${tight.length} months look`} tight`,
      `${tight.map((m) => `${monthName(m.key, { short: false })} (${money(m.leftover, { whole: true })})`).join(', ')}. `
      + 'Carry money over from the months before, or trim spending or trips in those months.')
    : callout('good', 'Every month is covered', `Your tightest month is ${monthName(forecast.tightest.key, { short: false })}, with ${money(forecast.tightest.leftover, { whole: true })} to spare.`);

  // ---- Month by month ----
  const outgoing = (m) => m.bills + m.debt + m.savings + m.spending;
  const chart = columnChart({
    points: forecast.months.map((m) => ({
      label: monthName(m.key),
      title: monthLabel(m.key),
      value: outgoing(m),
      tooltip: [
        { name: 'Income', value: money(m.income, { whole: true }) },
        { name: 'Bills', value: money(m.bills, { whole: true }) },
        { name: 'Debt payments', value: money(m.debt, { whole: true }) },
        { name: 'Savings', value: money(m.savings, { whole: true }) },
        { name: 'Spending', value: money(m.spending, { whole: true }), cls: 's1' },
        { name: 'Left over', value: money(m.leftover, { whole: true }) },
      ],
    })),
    label: `Money going out each month in ${year}, compared with your monthly salary`,
    format: (v) => money(v, { whole: true }),
    compact: moneyCompact,
    reference: { value: forecast.salary, label: `Salary ${money(forecast.salary, { whole: true })}` },
  });
  const table = h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
    h('thead', {}, h('tr', {},
      h('th', 'Month'), h('th', { class: 'r' }, 'Income'), h('th', { class: 'r' }, 'Bills'), h('th', { class: 'r' }, 'Debt'),
      h('th', { class: 'r' }, 'Savings'), h('th', { class: 'r' }, 'Spending'), h('th', 'Planned'), h('th', { class: 'r' }, 'Left over'))),
    h('tbody', {}, forecast.months.map((m) => h('tr', {},
      h('td', { class: 'strong nowrap' }, monthName(m.key, { short: false })),
      h('td', { class: 'r' }, money(m.income, { whole: true })),
      h('td', { class: 'r' }, money(m.bills, { whole: true })),
      h('td', { class: 'r' }, money(m.debt, { whole: true })),
      h('td', { class: 'r' }, money(m.savings, { whole: true })),
      h('td', { class: 'r' }, money(m.spending, { whole: true })),
      h('td', {}, m.events.map((e) => h('span', { class: ['badge', e.type === 'income' ? 'badge-good' : 'badge-accent'], style: { margin: '2px 4px 2px 0' } }, e.name))),
      h('td', { class: ['r', 'strong', m.leftover < 0 ? 'neg' : ''] }, money(m.leftover, { whole: true }))))),
    h('tfoot', {}, h('tr', {},
      h('td', 'Year'), h('td', { class: 'r' }, money(t.income, { whole: true })), h('td', { class: 'r' }, money(t.bills, { whole: true })),
      h('td', { class: 'r' }, money(t.debt, { whole: true })), h('td', { class: 'r' }, money(t.savings, { whole: true })),
      h('td', { class: 'r' }, money(t.spending, { whole: true })), h('td', ''), h('td', { class: 'r' }, money(t.leftover, { whole: true }))))));

  // ---- Category plan ----
  const ids = new Set([...Object.keys(forecast.averages), ...Object.keys(data.budgets)]);
  const rows = data.categories.filter((c) => ids.has(c.id)).map((c) => {
    const amount = moneyInput({
      class: 'input input-money input-sm input-inline',
      value: centsToInput(forecast.averages[c.id] || 0),
      'aria-label': `Planned monthly spending for ${c.name}`,
    });
    amount.addEventListener('change', () => {
      const cents = parseMoney(amount.value);
      overrides[c.id] = cents && cents > 0 ? cents : 0;
      ctx.rerender();
    });
    const history = forecast.monthly[c.id] || [];
    const peak = history.reduce((best, v, i) => (v > (history[best] || 0) ? i : best), 0);
    const seasonalNote = Math.max(...history, 0) > (forecast.averages[c.id] || 0) * 1.5
      ? `Peaks in ${monthName(`${year}-${String(peak + 1).padStart(2, '0')}`, { short: false })}` : '';
    return h('tr', {},
      h('td', {}, h('div', { class: 'strong' }, c.name), seasonalNote ? h('div', { class: 'tiny muted' }, seasonalNote) : null),
      h('td', { class: 'r' }, amount, c.id in overrides
        ? h('button', { type: 'button', class: 'link-btn tiny', style: { display: 'block', marginLeft: 'auto' }, onclick: () => { delete overrides[c.id]; ctx.rerender(); } }, 'Use forecast')
        : null),
      h('td', { class: 'r muted' }, money((forecast.averages[c.id] || 0) * 12, { whole: true })));
  });

  const savePlan = () => {
    ctx.update((d) => {
      d.plans[year] = {
        year,
        method: settings.method,
        inflationPct: settings.inflationPct,
        raisePct: settings.raisePct,
        salary: forecast.salary,
        income: forecast.months.map((m) => m.income),
        leftover: forecast.months.map((m) => m.leftover),
        categories: forecast.averages,
        monthly: forecast.monthly,
        overrides: { ...overrides },
        createdAt: new Date().toISOString(),
      };
    });
    toast(`Your ${year} plan is saved. Come back during the year to see how you're tracking.`);
  };
  const applyBudgets = async () => {
    const ok = await confirmDialog({
      title: 'Use these as your monthly budgets?',
      message: 'Your category budgets will be replaced with the planned monthly amounts.',
      confirmLabel: 'Replace budgets',
    });
    if (!ok) return;
    ctx.update((d) => {
      d.budgets = {};
      for (const [id, cents] of Object.entries(forecast.averages)) if (cents > 0) d.budgets[id] = Math.ceil(cents / 100) * 100;
    });
    toast('Budgets updated from your forecast.');
  };

  // ---- Tracking this year's plan ----
  const currentPlan = data.plans[currentYear];
  const tracking = currentPlan ? planVsActual(data, currentPlan, today) : null;
  const trackingCard = tracking ? card(`How ${currentYear} is going`,
    `Planned vs. actual spending through ${monthLabel(tracking.through)}${tracking.inProgress ? ' (this month is still in progress)' : ''}.`,
    h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
      h('thead', {}, h('tr', {}, h('th', 'Category'), h('th', { class: 'r' }, 'Planned'), h('th', { class: 'r' }, 'Actual'), h('th', { class: 'r' }, 'Difference'))),
      h('tbody', {}, tracking.rows.map((r) => h('tr', {},
        h('td', { class: 'strong' }, categoryName(data, r.id)),
        h('td', { class: 'r' }, money(r.planned)),
        h('td', { class: 'r' }, money(r.actual)),
        h('td', { class: 'r' }, h('span', { class: r.difference < 0 ? 'neg' : 'pos' }, r.difference < 0 ? `${money(-r.difference)} over` : `${money(r.difference)} under`))))),
      h('tfoot', {}, h('tr', {}, h('td', 'Total'), h('td', { class: 'r' }, money(tracking.planned)), h('td', { class: 'r' }, money(tracking.actual)),
        h('td', { class: 'r' }, money(tracking.planned - tracking.actual))))))) : null;

  return h('div', { class: 'stack-lg' },
    header,
    kpis,
    warning,
    setAside > 0 ? callout('info', `Set aside ${money(setAside, { whole: true })} a month for planned trips and holidays`,
      'That covers everything you have planned in the next 12 months by the time each one comes around.') : null,
    card('Month by month', 'Columns show all the money going out each month (bills, debt, savings and spending); the line is your monthly salary.',
      chart, h('div', { style: { marginTop: '14px' } }, table)),
    card('Spending plan by category', 'Average per month across the year. Type a new amount to set a flat monthly plan for that category.',
      h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
        h('thead', {}, h('tr', {}, h('th', 'Category'), h('th', { class: 'r' }, 'Per month'), h('th', { class: 'r' }, 'Per year'))),
        h('tbody', {}, rows)))),
    h('div', { class: 'row' },
      h('button', { type: 'button', class: 'btn btn-primary', onclick: savePlan }, `Save ${year} plan`),
      h('button', { type: 'button', class: 'btn', onclick: applyBudgets }, 'Use as my monthly budgets')),
    trackingCard,
    h('p', { class: 'small muted' }, DISCLAIMER));
}

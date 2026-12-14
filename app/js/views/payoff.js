import { h, icon, moneyInput, segmented, toast } from '../dom.js';
import { money, moneyCompact, parseMoney, centsToInput, monthLabel, monthName, durationLabel } from '../format.js';
import { comparePayoff, extraScenarios, debtStats, monthOf, addMonths, monthSummary } from '../finance.js';
import { lineChart, legend } from '../charts.js';
import { card, callout, empty, DISCLAIMER } from './common.js';

const NAMES = { avalanche: 'Avalanche', snowball: 'Snowball', custom: 'Your own order', minimum: 'Minimum payments only' };
const DESCRIPTIONS = {
  avalanche: 'Highest interest rate first - saves the most money.',
  snowball: 'Smallest balance first - quick wins keep you motivated.',
  custom: 'The order you choose, like a loan from family first.',
  minimum: 'Only the minimums, no extra.',
};

function averageLeftover(data, todayIso) {
  const current = monthOf(todayIso);
  const months = [1, 2, 3].map((n) => addMonths(current, -n))
    .filter((key) => data.transactions.some((t) => t.date.startsWith(key)));
  if (!months.length) return null;
  const total = months.reduce((sum, key) => sum + monthSummary(data, key, todayIso).leftover, 0);
  return Math.round(total / months.length);
}

export function payoffView(ctx) {
  const { data, today } = ctx;
  const current = monthOf(today);
  const active = data.debts.filter((d) => d.balance > 0);
  if (!data.debts.length) {
    return card('Debt payoff plan', null, empty('Add your debts first, then come back here for a month-by-month payoff plan.', 'Add a debt', () => ctx.go('debts')));
  }
  if (!active.length) {
    return card('Debt payoff plan', null, h('div', { class: 'empty' }, h('p', { class: 'strong' }, '🎉 You have no debt balances left.'),
      h('p', 'Point the money you used for debt payments at a savings goal next.')));
  }

  const { extra } = data.settings.payoff;
  const { order } = data.settings.payoff;
  const cmp = comparePayoff(data.debts, extra, order);
  const strategy = data.settings.payoff.strategy;
  const chosen = cmp[strategy];
  const stats = debtStats(data.debts);
  const free = (months) => monthLabel(addMonths(current, months));
  const nameOf = Object.fromEntries(data.debts.map((d) => [d.id, d.name]));

  // ---- Extra payment input ----
  const extraInput = moneyInput({ value: extra ? centsToInput(extra) : '', 'aria-label': 'Extra monthly payment', class: 'input input-money', style: { maxWidth: '160px' } });
  const applyExtra = (cents) => {
    ctx.update((d) => { d.settings.payoff.extra = Math.max(0, cents); });
  };
  extraInput.addEventListener('change', () => {
    const cents = parseMoney(extraInput.value);
    if (extraInput.value.trim() && (cents === null || cents < 0)) {
      toast('Enter a positive amount.', 'error');
      return;
    }
    applyExtra(cents || 0);
  });
  const leftover = averageLeftover(data, today);
  const suggestion = leftover && leftover > 20_00 ? Math.floor((leftover * 0.5) / 10_00) * 10_00 : 0;

  const planCard = card('Your monthly plan', null,
    h('div', { class: 'stack' },
      h('div', { class: 'row' },
        h('label', { class: 'field', style: { flex: '0 1 220px' } },
          h('span', { class: 'field-label' }, 'Extra toward debt each month'),
          extraInput),
        h('div', { class: 'stack-sm', style: { flex: '1 1 260px' } },
          h('span', { class: 'field-label' }, 'Strategy'),
          segmented('strategy', [['avalanche', 'Avalanche'], ['snowball', 'Snowball'], ['custom', 'My order']], strategy,
            (v) => ctx.update((d) => {
              // Your own order starts from the plan you were looking at.
              if (v === 'custom' && !d.settings.payoff.order.length) d.settings.payoff.order = [...cmp[strategy].order];
              d.settings.payoff.strategy = v;
            })))),
      suggestion > 0 && suggestion !== extra ? h('p', { class: 'small muted' },
        `Recently you've had about ${money(leftover, { whole: true })} left over each month. `,
        h('button', { type: 'button', class: 'link-btn', onclick: () => applyExtra(extra + suggestion) }, `Add ${money(suggestion, { whole: true })} of it to debt`),
        ' (half, so you keep a cushion).') : null,
      h('p', {}, 'Pay the minimum on every debt (', h('strong', money(stats.totalMinimum)), ') plus ', h('strong', money(extra)),
        ' extra = ', h('strong', money(stats.totalMinimum + extra)), ' a month. ',
        chosen.feasible
          ? ['Everything extra goes to ', h('strong', nameOf[chosen.order[0]]), ' first.']
          : 'At this level, interest grows faster than you pay it down.')));

  // ---- Recommendation ----
  let rec;
  if (cmp.reason === 'infeasible') {
    rec = callout('danger', 'These payments won\'t pay off your debt',
      'Interest is growing faster than your payments. Increase the extra amount, or contact your lenders about a lower rate or a hardship plan.');
  } else if (cmp.reason === 'single') {
    rec = callout('good', `Put every extra dollar toward ${active[0].name}`,
      `With one debt, avalanche and snowball are the same plan. You'll be debt-free by ${free(cmp.avalanche.months)}.`);
  } else if (cmp.reason === 'same-order') {
    rec = callout('good', `Both strategies agree: start with ${nameOf[cmp.avalanche.order[0]]}`,
      'Your highest-interest debts are also your smallest, so avalanche and snowball pay them off in the same order - '
      + `you get the quick wins and the lowest interest. You'll be debt-free by ${free(cmp.avalanche.months)}.`);
  } else if (cmp.reason === 'saves-interest') {
    rec = callout('good', 'Recommended: Avalanche (highest interest rate first)',
      `It saves you ${money(cmp.difference)} in interest compared with snowball, and you'll be debt-free by ${free(cmp.avalanche.months)}. `
      + `Snowball would pay off your first debt in ${durationLabel(cmp.snowball.payoffs[0]?.month)} vs. ${durationLabel(cmp.avalanche.payoffs[0]?.month)}, if quick wins matter more to you.`);
  } else {
    rec = callout('good', 'Recommended: Snowball (smallest balance first)',
      `It costs only ${money(Math.max(0, cmp.difference))} more in interest than avalanche, and your first debt is gone in ${durationLabel(cmp.snowball.payoffs[0]?.month)}. `
      + 'Those quick wins make it easier to stick with the plan.');
  }

  // ---- Comparison table ----
  const strategies = ['avalanche', 'snowball', ...(strategy === 'custom' ? ['custom'] : []), 'minimum'];
  const compare = card('Compare strategies', 'Same total payment each month; what differs is which debt gets the extra.',
    h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
      h('thead', {}, h('tr', {}, h('th', 'Strategy'), h('th', 'Debt-free by'), h('th', 'Time'), h('th', { class: 'r' }, 'Total interest'), h('th', { class: 'r' }, 'Saved vs. minimums'))),
      h('tbody', {}, strategies.map((key) => {
        const sim = cmp[key];
        return h('tr', {},
          h('td', {}, h('div', { class: 'strong' }, NAMES[key],
            key === cmp.recommended && cmp.reason !== 'infeasible' ? h('span', { class: 'badge badge-good', style: { marginLeft: '6px' } }, 'Recommended') : null,
            key === strategy ? h('span', { class: 'badge badge-accent', style: { marginLeft: '6px' } }, 'Your plan') : null),
          h('div', { class: 'tiny muted' }, DESCRIPTIONS[key])),
          h('td', {}, sim.feasible ? free(sim.months) : 'Never at this rate'),
          h('td', { class: 'nowrap' }, sim.feasible ? durationLabel(sim.months) : '—'),
          h('td', { class: 'r' }, sim.feasible ? money(sim.totalInterest) : '—'),
          h('td', { class: 'r' }, key === 'minimum' ? '—'
            : sim.feasible && cmp.minimum.feasible ? h('span', { class: 'pos strong' }, money(cmp.minimum.totalInterest - sim.totalInterest))
              : sim.feasible ? 'Pays it off' : '—'));
      })))));

  // ---- Chart: total balance over time ----
  const horizon = Math.max(cmp.avalanche.months, cmp.snowball.months, strategy === 'custom' ? cmp.custom.months : 0);
  const minLength = cmp.minimum.feasible ? Math.min(cmp.minimum.timeline.length, horizon * 2 + 1) : horizon * 2 + 1;
  const series = [
    { name: 'Avalanche', cls: 'l1', values: cmp.avalanche.timeline.map((p) => p.balance) },
    { name: 'Snowball', cls: 'l2', values: cmp.snowball.timeline.map((p) => p.balance) },
    ...(strategy === 'custom' ? [{ name: 'Your order', cls: 'l3', values: cmp.custom.timeline.map((p) => p.balance) }] : []),
    { name: 'Minimums only', cls: 'l-context', values: cmp.minimum.timeline.slice(0, minLength).map((p) => p.balance) },
  ];
  const chartCard = card('Total debt over time', cmp.minimum.feasible && cmp.minimum.months > minLength - 1
    ? `Minimum payments alone would take until ${free(cmp.minimum.months)} (cut off here).` : 'Balance remaining each month.',
  lineChart({
    series,
    label: 'Total debt balance by month for each strategy',
    format: (v) => money(v, { whole: true }),
    compact: moneyCompact,
    xLabel: (i, long) => {
      const key = addMonths(current, i);
      return long ? monthLabel(key) : `${monthName(key)} ’${key.slice(2, 4)}`;
    },
  }),
  legend(series.map((sr) => ({ label: sr.name, cls: sr.cls.replace('l', 's'), line: true }))));

  // ---- Payoff order ----
  const budget = stats.totalMinimum + extra;
  const move = (id, by) => ctx.update((d) => {
    const list = [...chosen.order];
    const from = list.indexOf(id);
    const to = from + by;
    if (from < 0 || to < 0 || to >= list.length) return;
    [list[from], list[to]] = [list[to], list[from]];
    // Keep paid-off debts' places too, in case a balance comes back.
    d.settings.payoff.order = [...list, ...d.settings.payoff.order.filter((x) => !list.includes(x))];
  });
  const paidOffBy = Object.fromEntries(chosen.payoffs.map((p) => [p.id, p.month]));
  const customOrder = () => h('ol', { class: 'step-list order-list' }, chosen.order.map((id, i) => {
    const debt = data.debts.find((d) => d.id === id);
    return h('li', {}, h('div', { class: 'row between order-row' },
      h('div', { class: 'grow' },
        h('div', { class: 'strong' }, debt.name, chosen.feasible && paidOffBy[id] ? ` - paid off by ${free(paidOffBy[id])}` : ''),
        h('div', { class: 'small muted' }, `${debt.apr}% APR, ${money(debt.balance)} today.`)),
      h('div', { class: 'row order-buttons' },
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Move ${debt.name} up`, disabled: i === 0, onclick: () => move(id, -1) }, icon('chevron-up')),
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Move ${debt.name} down`, disabled: i === chosen.order.length - 1, onclick: () => move(id, 1) }, icon('chevron-down')))));
  }));
  const orderCard = card(`Payoff order · ${NAMES[strategy]}`, strategy === 'custom'
    ? 'Extra money goes to the top debt first. Use the arrows to change the order. When a debt is paid off, its payment rolls into the next one.'
    : 'When a debt is paid off, its payment rolls into the next one.',
    strategy === 'custom' ? [
      customOrder(),
      chosen.feasible && cmp.avalanche.feasible && chosen.totalInterest > cmp.avalanche.totalInterest
        ? h('p', { class: 'small muted' }, `This order costs ${money(chosen.totalInterest - cmp.avalanche.totalInterest)} more in interest than avalanche. That can be worth it for the debts that matter most to you.`)
        : null,
      chosen.feasible ? null : h('p', { class: 'muted' }, 'Increase your monthly payment to pay these off.'),
    ] : chosen.feasible
      ? h('ol', { class: 'step-list' }, chosen.payoffs.map((p, i) => {
        const debt = data.debts.find((d) => d.id === p.id);
        return h('li', {}, h('div', {},
          h('div', { class: 'strong' }, `${p.name} - paid off by ${free(p.month)}`),
          h('div', { class: 'small muted' },
            i === 0 ? `Focus here first: ${money(debt.minPayment)} minimum + ${money(Math.max(0, budget - stats.totalMinimum))} extra.`
              : `Then roll the freed-up payments into it. ${debt.apr}% APR, ${money(debt.balance)} today.`)));
      }))
      : h('p', { class: 'muted' }, 'Increase your monthly payment to see a payoff order.'));

  // ---- What if I paid more? ----
  const scenarios = extraScenarios(data.debts, strategy, extra, undefined, order);
  const base = scenarios[0];
  const whatIf = card('What if you paid more?', strategy === 'custom' ? 'Using your own order.' : `Using the ${NAMES[strategy].toLowerCase()} strategy.`,
    h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
      h('thead', {}, h('tr', {}, h('th', 'Extra per month'), h('th', 'Debt-free by'), h('th', { class: 'r' }, 'Months sooner'), h('th', { class: 'r' }, 'Interest saved'), h('th', ''))),
      h('tbody', {}, scenarios.map((sc) => h('tr', {},
        h('td', { class: 'strong' }, sc.add === 0 ? `${money(sc.extra, { whole: true })} (current)` : `${money(sc.extra, { whole: true })} (+${money(sc.add, { whole: true })})`),
        h('td', {}, sc.feasible ? free(sc.months) : 'Never at this rate'),
        h('td', { class: 'r' }, sc.add && sc.feasible && base.feasible ? String(base.months - sc.months) : '—'),
        h('td', { class: 'r' }, sc.add && sc.feasible && base.feasible ? h('span', { class: 'pos' }, money(base.totalInterest - sc.totalInterest)) : '—'),
        h('td', { class: 'actions' }, sc.add ? h('button', { type: 'button', class: 'btn btn-sm', onclick: () => applyExtra(sc.extra) }, 'Use this') : null)))))));

  // ---- Schedule (table view of the chart) ----
  const schedule = h('details', { class: 'disclosure' },
    h('summary', 'Show the month-by-month schedule'),
    h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
      h('thead', {}, h('tr', {}, h('th', 'Month'), h('th', { class: 'r' }, 'Paid'), h('th', { class: 'r' }, 'Interest'), h('th', { class: 'r' }, 'Balance left'))),
      h('tbody', {}, chosen.timeline.slice(1, 121).map((p) => h('tr', {},
        h('td', {}, monthLabel(addMonths(current, p.month))),
        h('td', { class: 'r' }, money(p.paid)),
        h('td', { class: 'r' }, money(p.interest)),
        h('td', { class: 'r' }, money(p.balance))))))),
    chosen.timeline.length > 121 ? h('p', { class: 'small muted' }, 'Showing the first 10 years.') : null);

  return h('div', { class: 'stack-lg' },
    rec,
    planCard,
    h('div', { class: 'grid-2' }, orderCard, chartCard),
    compare,
    whatIf,
    card(null, null, schedule),
    h('p', { class: 'small muted' }, 'Estimates assume fixed rates and minimums, with interest charged monthly. ', DISCLAIMER));
}

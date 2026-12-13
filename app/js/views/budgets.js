import { h, icon, moneyInput, toast, confirmDialog } from '../dom.js';
import { money, parseMoney, centsToInput, monthLabel } from '../format.js';
import { monthSummary, budgetRows } from '../finance.js';
import { card, stat, meter } from './common.js';

function roundUpTo(cents, step) {
  return Math.ceil(cents / step) * step;
}

export function budgetsView(ctx) {
  const { data, month, today } = ctx;
  const summary = monthSummary(data, month, today);
  const rows = budgetRows(data, month, today);
  const statsHost = h('div', { class: 'kpis' });

  function renderStats() {
    const budgeted = Object.values(data.budgets).reduce((a, b) => a + b, 0);
    const unassigned = summary.available - budgeted;
    statsHost.replaceChildren(
      stat('Available for spending', money(summary.available), 'Income minus bills, debt payments and savings', summary.available < 0 ? 'neg' : ''),
      stat('Budgeted', money(budgeted), `${Object.keys(data.budgets).length} categories`),
      unassigned >= 0
        ? stat('Not yet budgeted', money(unassigned), 'Room for other spending or extra savings')
        : stat('Over-budgeted by', money(-unassigned), 'Your budgets add up to more than you have', 'neg'));
  }

  const tableRows = rows.map((r) => {
    const leftCell = h('td', { class: 'r' });
    const meterCell = h('td', { style: { minWidth: '120px' } });
    const budgetInput = moneyInput({
      class: 'input input-money input-sm input-inline',
      value: r.budget ? centsToInput(r.budget) : '',
      placeholder: '—',
      'aria-label': `Monthly budget for ${r.category.name}`,
    });
    const refreshRow = () => {
      const budget = data.budgets[r.category.id] || 0;
      if (!budget) {
        leftCell.replaceChildren(h('span', { class: 'muted' }, '—'));
        meterCell.replaceChildren();
        return;
      }
      const left = budget - r.spent;
      leftCell.replaceChildren(h('span', { class: ['num', left < 0 ? 'neg' : ''] }, left < 0 ? `${money(-left)} over` : money(left)));
      meterCell.replaceChildren(meter(r.spent / budget));
    };
    budgetInput.addEventListener('change', () => {
      const cents = parseMoney(budgetInput.value);
      if (budgetInput.value.trim() && (cents === null || cents < 0)) {
        toast('Budgets must be a positive amount.', 'error');
        budgetInput.value = data.budgets[r.category.id] ? centsToInput(data.budgets[r.category.id]) : '';
        return;
      }
      // Update in place (no full re-render) so tabbing to the next field keeps focus.
      ctx.update((d) => {
        if (cents > 0) d.budgets[r.category.id] = cents;
        else delete d.budgets[r.category.id];
      }, { rerender: false });
      budgetInput.value = cents > 0 ? centsToInput(cents) : '';
      refreshRow();
      renderStats();
    });
    refreshRow();
    return h('tr', {},
      h('td', {}, h('span', { class: 'strong' }, r.category.name), ' ',
        h('span', { class: 'badge' }, r.category.kind === 'need' ? 'Need' : 'Want')),
      h('td', { class: 'r' }, budgetInput),
      h('td', { class: 'r' }, money(r.spent)),
      leftCell,
      meterCell,
      h('td', { class: 'r muted' }, r.avg3 ? money(r.avg3) : '—'));
  });
  renderStats();

  const fillFromAverages = () => {
    const candidates = rows.filter((r) => !data.budgets[r.category.id] && r.avg3 > 0);
    if (!candidates.length) {
      toast('No empty budgets with spending history to fill.');
      return;
    }
    ctx.update((d) => {
      for (const r of candidates) d.budgets[r.category.id] = roundUpTo(r.avg3, 10_00);
    });
    toast(`Filled ${candidates.length} budgets from your 3-month averages.`);
  };

  const clearAll = async () => {
    const ok = await confirmDialog({
      title: 'Clear all budgets?',
      message: 'This removes every category budget. Your transactions are not affected.',
      confirmLabel: 'Clear budgets',
      danger: true,
    });
    if (ok) ctx.update((d) => { d.budgets = {}; });
  };

  return h('div', { class: 'stack-lg' },
    statsHost,
    card(`Monthly budgets · ${monthLabel(month)}`, 'Budgets repeat every month. Type an amount and press Tab or Enter to save it.',
      h('div', { class: 'row', style: { marginBottom: '12px' } },
        h('button', { type: 'button', class: 'btn', onclick: fillFromAverages }, icon('sparkle'), 'Fill empty budgets from my 3-month averages'),
        Object.keys(data.budgets).length ? h('button', { type: 'button', class: 'btn btn-ghost', onclick: clearAll }, 'Clear all') : null),
      h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
        h('thead', {}, h('tr', {},
          h('th', 'Category'), h('th', { class: 'r' }, 'Budget'), h('th', { class: 'r' }, 'Spent'), h('th', { class: 'r' }, 'Left'),
          h('th', 'Progress'), h('th', { class: 'r' }, '3-mo average'))),
        h('tbody', {}, tableRows)))));
}

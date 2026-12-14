import { h, icon, moneyInput, toast, confirmDialog } from '../dom.js';
import { money, parseMoney, centsToInput, monthLabel } from '../format.js';
import { monthSummary, budgetRows, monthOf } from '../finance.js';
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
    const meterCell = h('td', { class: 'hide-phone', style: { minWidth: '120px' } });
    const carryHost = h('div');
    const budgetInput = moneyInput({
      class: 'input input-money input-sm input-inline',
      value: r.budget ? centsToInput(r.budget) : '',
      placeholder: '—',
      'aria-label': `Monthly budget for ${r.category.name}`,
    });
    const refreshRow = () => {
      const now = budgetRows(ctx.data, month, today).find((x) => x.category.id === r.category.id) || r;
      renderCarry(now);
      if (!now.budget) {
        leftCell.replaceChildren(h('span', { class: 'muted' }, '—'));
        meterCell.replaceChildren();
        return;
      }
      leftCell.replaceChildren(...[
        h('span', { class: ['num', now.left < 0 ? 'neg' : ''] }, now.left < 0 ? `${money(-now.left)} over` : money(now.left)),
        now.carried ? h('div', { class: 'tiny muted' }, now.carried > 0 ? `incl. ${money(now.carried)} carried over` : `${money(-now.carried)} overspent before`) : null,
      ].filter(Boolean));
      meterCell.replaceChildren(meter(now.available > 0 ? now.spent / now.available : 1));
    };
    // Carry-over: what's left in this category moves to next month, like an envelope.
    function renderCarry(now) {
      if (!now.budget) { carryHost.replaceChildren(); return; }
      const box = h('input', {
        type: 'checkbox',
        checked: now.rollover,
        'aria-label': `Carry over what's left of ${r.category.name} each month`,
        onchange: () => {
          const on = box.checked;
          ctx.update((d) => {
            if (on) d.rollover[r.category.id] = monthOf(today);
            else delete d.rollover[r.category.id];
          }, { rerender: false });
          refreshRow();
          toast(on
            ? `What's left of ${r.category.name} at the end of ${monthLabel(monthOf(today))} carries over to next month.`
            : `${r.category.name} starts fresh every month again.`);
        },
      });
      carryHost.replaceChildren(h('label', { class: 'check check-sm' }, box, h('span', 'Carry over')));
    }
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
        else {
          delete d.budgets[r.category.id];
          delete d.rollover[r.category.id];
        }
      }, { rerender: false });
      budgetInput.value = cents > 0 ? centsToInput(cents) : '';
      refreshRow();
      renderStats();
    });
    refreshRow();
    return h('tr', {},
      h('td', {}, h('span', { class: 'strong' }, r.category.name), ' ',
        h('span', { class: 'badge' }, r.category.kind === 'need' ? 'Need' : 'Want'),
        carryHost),
      h('td', { class: 'r' }, budgetInput),
      h('td', { class: 'r hide-phone' }, money(r.spent)),
      leftCell,
      meterCell,
      h('td', { class: 'r muted hide-phone' }, r.avg3 ? money(r.avg3) : '—'));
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
    if (ok) ctx.update((d) => { d.budgets = {}; d.rollover = {}; });
  };

  return h('div', { class: 'stack-lg' },
    statsHost,
    card(`Monthly budgets · ${monthLabel(month)}`, 'Budgets repeat every month. Type an amount and press Tab or Enter to save it. Tick "Carry over" to move what\'s left (or overspent) into next month.',
      h('div', { class: 'row', style: { marginBottom: '12px' } },
        h('button', { type: 'button', class: 'btn', onclick: fillFromAverages }, icon('sparkle'), 'Fill empty budgets from my 3-month averages'),
        Object.keys(data.budgets).length ? h('button', { type: 'button', class: 'btn btn-ghost', onclick: clearAll }, 'Clear all') : null),
      h('div', { class: 'table-wrap' }, h('table', { class: 'table budgets-table' },
        h('thead', {}, h('tr', {},
          h('th', 'Category'), h('th', { class: 'r' }, 'Budget'), h('th', { class: 'r hide-phone' }, 'Spent'), h('th', { class: 'r' }, 'Left'),
          h('th', { class: 'hide-phone' }, 'Progress'), h('th', { class: 'r hide-phone' }, '3-mo average'))),
        h('tbody', {}, tableRows)))));
}

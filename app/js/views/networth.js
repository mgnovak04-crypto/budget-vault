// Net worth: everything you own minus everything you owe, tracked month by month.

import { h, icon, modal, field, input, moneyInput, select, errorText, toast } from '../dom.js';
import { money, moneyCompact, parseMoney, centsToInput, monthLabel, monthName } from '../format.js';
import { netWorth, monthOf } from '../finance.js';
import { ASSET_KINDS, uid, applyEdits } from '../store.js';
import { card, stat, empty, addButton } from './common.js';
import { lineChart, legend } from '../charts.js';

function assetDialog(ctx, existing) {
  const item = existing || { name: '', kind: 'savings', value: null };
  const before = existing ? structuredClone(existing) : null; // to save only what the user changes
  const name = input({ required: true, maxlength: 60, placeholder: 'e.g. Savings account, Index fund, Car', value: item.name });
  const kind = select(Object.entries(ASSET_KINDS), item.kind);
  const value = moneyInput({ required: true, value: item.value != null ? centsToInput(item.value) : '' });
  const error = errorText();
  const form = h('form', { class: 'stack', novalidate: true },
    h('div', { class: 'form-grid' },
      h('div', { class: 'full' }, field('Name', name)),
      field('Type', kind),
      field('Current value', value, 'Update it whenever you check your balance.')),
    error,
    h('div', { class: 'modal-actions' },
      existing ? h('button', {
        type: 'button',
        class: 'btn btn-danger left',
        onclick: () => {
          ctx.update((d) => { d.assets = d.assets.filter((a) => a.id !== existing.id); recordSnapshot(d, ctx.today); });
          dlg.close();
        },
      }, icon('trash'), 'Delete') : null,
      h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Cancel'),
      h('button', { type: 'submit', class: 'btn btn-primary' }, existing ? 'Save' : 'Add')));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const cents = parseMoney(value.value);
    if (!name.value.trim()) { error.textContent = 'Give it a name.'; return; }
    if (cents === null) { error.textContent = 'Enter the current value.'; return; }
    const record = { id: existing?.id || uid(), name: name.value.trim(), kind: kind.value, value: cents };
    ctx.update((d) => {
      const i = d.assets.findIndex((a) => a.id === record.id);
      if (i >= 0) d.assets[i] = applyEdits(d.assets[i], before, record); else d.assets.push(record);
      recordSnapshot(d, ctx.today);
    });
    dlg.close();
    toast(existing ? 'Updated.' : 'Added.');
  });
  const dlg = modal(existing ? `Update ${existing.name}` : 'Add something you own', form);
}

/** Stores this month's totals (one point per month; the latest value wins). */
export function recordSnapshot(d, todayIso) {
  const nw = netWorth(d);
  const month = monthOf(todayIso);
  const point = { month, assets: nw.assets, debts: nw.debts };
  const i = d.netWorthHistory.findIndex((p) => p.month === month);
  if (i >= 0) d.netWorthHistory[i] = point; else d.netWorthHistory.push(point);
  d.netWorthHistory.sort((a, b) => a.month.localeCompare(b.month));
}

export function networthView(ctx) {
  const { data, today } = ctx;
  const nw = netWorth(data);
  const month = monthOf(today);
  const latest = data.netWorthHistory.find((p) => p.month === month);
  // Keep this month's point current as debts are paid down elsewhere in the app.
  if ((data.assets.length || data.debts.length) && (!latest || latest.assets !== nw.assets || latest.debts !== nw.debts)) {
    ctx.update((d) => recordSnapshot(d, today), { rerender: false });
  }
  const history = data.netWorthHistory;
  const first = history[0];
  const change = first && first.month !== month ? nw.net - (first.assets - first.debts) : null;

  const kpis = h('div', { class: 'kpis' },
    stat('Net worth', money(nw.net, { whole: true }), 'What you own minus what you owe', nw.net < 0 ? 'neg' : ''),
    stat('You own', money(nw.assets, { whole: true }), `${data.assets.length} ${data.assets.length === 1 ? 'item' : 'items'}`),
    stat('You owe', money(nw.debts, { whole: true }), 'From your Debts page'),
    change !== null ? stat(`Change since ${monthLabel(first.month)}`, `${change >= 0 ? '+' : ''}${money(change, { whole: true })}`, 'Keep it climbing', change < 0 ? 'neg' : 'pos') : null);

  const sorted = [...data.assets].sort((a, b) => b.value - a.value);
  const assetsCard = h('section', { class: 'card' },
    h('div', { class: 'card-head' },
      h('div', {}, h('h2', 'What you own'), h('p', { class: 'sub' }, 'Bank and savings accounts, investments, pension, home, car.')),
      addButton('Add', () => assetDialog(ctx), false)),
    sorted.length
      ? h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
        h('thead', {}, h('tr', {}, h('th', 'Name'), h('th', 'Type'), h('th', { class: 'r' }, 'Value'))),
        h('tbody', {}, sorted.map((a) => h('tr', { class: 'clickable', onclick: () => assetDialog(ctx, a) },
          h('td', { class: 'strong' }, a.name),
          h('td', { class: 'muted' }, ASSET_KINDS[a.kind]),
          h('td', { class: 'r' }, money(a.value, { whole: true }))))),
        h('tfoot', {}, h('tr', {}, h('td', { colspan: 2 }, 'Total'), h('td', { class: 'r' }, money(nw.assets, { whole: true }))))))
      : empty('Add your accounts and anything valuable you own to see your full picture.', 'Add something you own', () => assetDialog(ctx)));

  const chartCard = history.length >= 2
    ? card('Over time', 'One point per month; it updates as you change balances here and on the Debts page.',
      lineChart({
        series: [
          { name: 'You own', cls: 'l1', values: history.map((p) => p.assets) },
          { name: 'You owe', cls: 'l2', values: history.map((p) => p.debts) },
        ],
        label: 'What you own and what you owe, by month',
        format: (v) => money(v, { whole: true }),
        compact: moneyCompact,
        xLabel: (i, long) => (long ? monthLabel(history[i].month) : `${monthName(history[i].month)} ’${history[i].month.slice(2, 4)}`),
      }),
      legend([{ label: 'You own', cls: 's1', line: true }, { label: 'You owe', cls: 's2', line: true }]),
      h('details', { class: 'disclosure' },
        h('summary', 'Show as a table'),
        h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
          h('thead', {}, h('tr', {}, h('th', 'Month'), h('th', { class: 'r' }, 'Own'), h('th', { class: 'r' }, 'Owe'), h('th', { class: 'r' }, 'Net worth'))),
          h('tbody', {}, [...history].reverse().map((p) => h('tr', {},
            h('td', {}, monthLabel(p.month)),
            h('td', { class: 'r' }, money(p.assets, { whole: true })),
            h('td', { class: 'r' }, money(p.debts, { whole: true })),
            h('td', { class: ['r', 'strong', p.assets - p.debts < 0 ? 'neg' : ''] }, money(p.assets - p.debts, { whole: true })))))))))
    : card('Over time', null, h('p', { class: 'muted' }, 'Your history builds up one month at a time. Check back next month to see the trend.'));

  return h('div', { class: 'stack-lg' },
    kpis,
    assetsCard,
    chartCard,
    h('p', { class: 'small muted' }, 'Student loans and mortgages often make net worth negative at first - that\'s normal. The direction it moves matters most.'));
}

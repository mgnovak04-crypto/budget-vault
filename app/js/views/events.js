// Trips, holidays and other irregular money events, planned by month - so the
// expensive months (and the extra-income ones, like holiday pay) never surprise you.

import { h, icon, modal, field, input, moneyInput, select, segmented, errorText, toast } from '../dom.js';
import { money, parseMoney, centsToInput, monthLabel, monthName, dateLabel, plural } from '../format.js';
import { upcomingEvents, monthlySetAside, seasonalSpikes, easterSunday, eventMonth, monthOf, addMonths } from '../finance.js';
import { categoryName, categoryOptions, uid, applyEdits } from '../store.js';
import { card, stat, empty, addButton, MONTH_OPTIONS } from './common.js';
import { goalDialog } from './goals.js';

const MONTHS = MONTH_OPTIONS.map(([value, label]) => [value, label]);

function whenText(event) {
  const month = event.anchor === 'easter' ? 'Easter (March or April)' : MONTHS[event.month - 1][1];
  return event.year === null ? `${month}, every year` : `${month} ${event.year}`;
}

/** Add or edit a planned trip, holiday or extra income. `preset` pre-fills a new one. */
export function eventDialog(ctx, existing, preset = {}) {
  const currentYear = Number(ctx.today.slice(0, 4));
  const item = existing || { type: 'expense', name: '', month: 7, anchor: null, year: null, amount: null, categoryId: 'travel', ...preset };
  const before = existing ? structuredClone(existing) : null; // to save only what the user changes
  let type = item.type;
  const name = input({ required: true, maxlength: 60, placeholder: 'e.g. Summer in Spain, Christmas, Holiday pay', value: item.name });
  const month = select([...MONTHS, ['easter', 'Easter (moves each year)']], item.anchor === 'easter' ? 'easter' : String(item.month));
  const repeat = select([
    ['every', 'Every year'],
    ...Array.from({ length: 6 }, (_, i) => [String(currentYear + i), `Only in ${currentYear + i}`]),
  ], item.year === null ? 'every' : String(item.year));
  const amount = moneyInput({ required: true, value: item.amount != null ? centsToInput(item.amount) : '' });
  const category = select(categoryOptions(ctx.data), item.categoryId === 'income' ? 'travel' : item.categoryId);
  const categoryField = field('Category', category, 'Planned amounts replace last year\'s spending in this category for that month in your forecast.');
  const amountField = field('Estimated cost', amount);
  const sync = () => {
    categoryField.hidden = type !== 'expense';
    amountField.querySelector('.field-label').textContent = type === 'expense' ? 'Estimated cost' : 'Expected amount (after tax)';
  };
  sync();
  const error = errorText();
  const form = h('form', { class: 'stack', novalidate: true },
    segmented('event-type', [['expense', 'Trip or expense'], ['income', 'Extra income']], type, (v) => { type = v; sync(); }),
    h('div', { class: 'form-grid' },
      h('div', { class: 'full' }, field('Name', name)),
      field('Month', month),
      field('How often', repeat),
      amountField,
      categoryField),
    error,
    h('div', { class: 'modal-actions' },
      existing ? h('button', {
        type: 'button',
        class: 'btn btn-danger left',
        onclick: () => {
          ctx.update((d) => { d.events = d.events.filter((e) => e.id !== existing.id); });
          dlg.close();
        },
      }, icon('trash'), 'Delete') : null,
      h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Cancel'),
      h('button', { type: 'submit', class: 'btn btn-primary' }, existing ? 'Save' : 'Add to plan')));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const cents = parseMoney(amount.value);
    if (!name.value.trim()) { error.textContent = 'Give it a name.'; return; }
    if (!cents || cents <= 0) { error.textContent = 'Enter an amount greater than zero.'; return; }
    const record = {
      id: existing?.id || uid(),
      name: name.value.trim(),
      type,
      month: month.value === 'easter' ? 4 : Number(month.value),
      anchor: month.value === 'easter' ? 'easter' : null,
      year: repeat.value === 'every' ? null : Number(repeat.value),
      amount: cents,
      categoryId: type === 'income' ? 'income' : category.value,
    };
    ctx.update((d) => {
      const i = d.events.findIndex((x) => x.id === record.id);
      if (i >= 0) d.events[i] = applyEdits(d.events[i], before, record); else d.events.push(record);
    });
    dlg.close();
    toast(existing ? 'Saved.' : `${record.name} added to your plan.`);
  });
  const dlg = modal(existing ? `Edit ${existing.name}` : 'Plan a trip, holiday or extra income', form);
}

function suggestions(ctx) {
  const year = Number(ctx.today.slice(0, 4));
  const easters = [0, 1, 2].map((i) => easterSunday(year + 1 + i));
  const has = (name) => ctx.data.events.some((e) => e.name.toLowerCase() === name.toLowerCase());
  const list = [
    { name: 'Christmas & New Year', note: 'Gifts, food and travel in December', preset: { month: 12, categoryId: 'gifts' } },
    { name: 'Summer holiday', note: 'July is the classic holiday month', preset: { month: 7, categoryId: 'travel' } },
    { name: 'Easter', note: `Easter Sunday: ${easters.map((d) => dateLabel(d, { year: true })).join(', ')}`, preset: { anchor: 'easter', month: 4, categoryId: 'travel' } },
    { name: 'Winter break', note: 'February school holiday', preset: { month: 2, categoryId: 'travel' } },
    { name: 'Autumn break', note: 'October school holiday', preset: { month: 10, categoryId: 'travel' } },
    { name: 'Holiday pay', note: 'Feriepenger usually arrive in June', preset: { type: 'income', month: 6, categoryId: 'income' } },
    { name: 'Half-tax month', note: 'Less tax taken in December in Norway', preset: { type: 'income', month: 12, categoryId: 'income' } },
  ].filter((s) => !has(s.name));
  if (!list.length) return null;
  return card('Common holidays & money months', 'Add the ones that apply to you, then fill in an amount.',
    h('div', { class: 'checklist' }, list.map((s) => h('a', {
      href: '#/events',
      onclick: (e) => {
        e.preventDefault();
        eventDialog(ctx, null, { name: s.name, year: null, ...s.preset });
      },
    },
    h('span', { class: 'tick' }, icon('plus')),
    h('span', {}, h('strong', s.name), h('br'), h('span', { class: 'muted small' }, s.note))))));
}

export function eventsView(ctx) {
  const { data, today } = ctx;
  const current = monthOf(today);
  const upcoming = upcomingEvents(data, today, 24);
  const nextYear = upcoming.filter((u) => u.monthsAway < 12);
  const planned = nextYear.filter((u) => u.event.type === 'expense').reduce((a, u) => a + u.event.amount, 0);
  const extra = nextYear.filter((u) => u.event.type === 'income').reduce((a, u) => a + u.event.amount, 0);
  const setAside = monthlySetAside(data, today);

  // ---- Timeline of the next 24 months ----
  const byMonth = new Map();
  for (const u of upcoming) {
    if (!byMonth.has(u.key)) byMonth.set(u.key, []);
    byMonth.get(u.key).push(u);
  }
  const shownFirst = new Set();
  const timeline = byMonth.size
    ? h('div', { class: 'list' }, [...byMonth.entries()].map(([key, items]) => h('div', { class: 'list-item top', style: { alignItems: 'flex-start' } },
      h('div', { style: { minWidth: '120px' } },
        h('div', { class: 'strong' }, monthLabel(key)),
        h('div', { class: 'meta' }, key === current ? 'This month' : `In ${plural(items[0].monthsAway, 'month')}`)),
      h('div', { class: 'grow stack-sm' }, items.map((u) => {
        const firstTime = !shownFirst.has(u.event.id);
        shownFirst.add(u.event.id);
        return h('div', { class: 'row between' },
          h('span', {},
            h('button', { type: 'button', class: 'link-btn', onclick: () => eventDialog(ctx, u.event) }, u.event.name), ' ',
            h('span', { class: ['badge', u.event.type === 'income' ? 'badge-good' : ''] }, u.event.type === 'income' ? 'Extra income' : categoryName(data, u.event.categoryId))),
          h('span', { class: 'row', style: { gap: '8px' } },
            u.event.type === 'expense' && firstTime && u.monthsAway > 0
              ? h('span', { class: 'tiny muted' }, `save ${money(u.setAside, { whole: true })}/mo`) : null,
            h('span', { class: ['num', 'strong', u.event.type === 'income' ? 'pos' : ''] },
              `${u.event.type === 'income' ? '+' : ''}${money(u.event.amount, { whole: true })}`)));
      })))))
    : empty('Nothing planned yet. Add your next trip, the holidays you celebrate, or extra income like holiday pay.', 'Plan something', () => eventDialog(ctx));

  // ---- Ideas from spending history ----
  const spikes = seasonalSpikes(data, today)
    .filter((s) => !data.events.some((e) => e.type === 'expense' && e.categoryId === s.categoryId && eventMonth(e, Number(s.key.slice(0, 4)) + 1) === Number(s.key.slice(5, 7))))
    .slice(0, 4);
  const historyCard = spikes.length ? card('Spotted in your spending', 'Months that cost more than usual last year. Plan for them so they don\'t surprise you again.',
    h('div', { class: 'list' }, spikes.map((s) => h('div', { class: 'list-item' },
      h('div', { class: 'grow' },
        h('div', { class: 'title' }, `${monthLabel(s.key)}: ${money(s.amount, { whole: true })} on ${categoryName(data, s.categoryId)}`),
        h('div', { class: 'meta' }, `A typical month is about ${money(s.average, { whole: true })}.`)),
      h('button', {
        type: 'button',
        class: 'btn btn-sm',
        onclick: () => eventDialog(ctx, null, {
          name: `${categoryName(data, s.categoryId)} in ${monthName(s.key, { short: false })}`,
          month: Number(s.key.slice(5, 7)),
          year: null,
          amount: Math.ceil(s.amount / 100_00) * 100_00,
          categoryId: s.categoryId,
        }),
      }, 'Plan it every year'))))) : null;

  // ---- Everything planned ----
  const all = [...data.events].sort((a, b) => (a.year ?? 0) - (b.year ?? 0) || eventMonth(a, 2000) - eventMonth(b, 2000));
  const listCard = data.events.length ? card('Everything you\'ve planned', null,
    h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
      h('thead', {}, h('tr', {}, h('th', 'Name'), h('th', 'When'), h('th', { class: 'r' }, 'Amount'), h('th', ''))),
      h('tbody', {}, all.map((e) => h('tr', { class: 'clickable', onclick: () => eventDialog(ctx, e) },
        h('td', {}, h('span', { class: 'strong' }, e.name), ' ', h('span', { class: ['badge', e.type === 'income' ? 'badge-good' : ''] }, e.type === 'income' ? 'Income' : categoryName(data, e.categoryId))),
        h('td', { class: 'muted' }, whenText(e)),
        h('td', { class: ['r', e.type === 'income' ? 'pos' : ''] }, money(e.amount, { whole: true })),
        h('td', { class: 'actions' }, e.type === 'expense' ? h('button', {
          type: 'button',
          class: 'btn btn-sm',
          title: 'Create a savings goal for this',
          onclick: (ev) => {
            ev.stopPropagation();
            const next = upcoming.find((u) => u.event.id === e.id);
            goalDialog(ctx, null, {
              name: e.name,
              kind: 'savings',
              target: e.amount,
              targetDate: next ? addMonths(next.key, -1) > current ? addMonths(next.key, -1) : next.key : '',
              monthly: next ? next.setAside : null,
            });
          },
        }, 'Save for it') : null))))))) : null;

  return h('div', { class: 'stack-lg' },
    h('div', { class: 'kpis' },
      stat('Planned in the next 12 months', money(planned, { whole: true }), 'Trips, holidays and big one-offs'),
      stat('Set aside each month', money(setAside, { whole: true }), 'To have it ready in time'),
      stat('Extra income coming', money(extra, { whole: true }), 'Holiday pay, bonuses and similar')),
    h('div', { class: 'row between' },
      h('h2', 'Coming up'),
      addButton('Plan something', () => eventDialog(ctx))),
    card(null, 'The next two years. Anything that repeats shows up every year.', timeline),
    historyCard,
    suggestions(ctx),
    listCard,
    h('p', { class: 'small muted' }, 'Planned items feed into your next-year forecast in the month they happen.'));
}


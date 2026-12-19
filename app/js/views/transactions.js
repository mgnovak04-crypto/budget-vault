import {
  h, fill, icon, modal, field, input, moneyInput, select, segmented, checkbox, errorText, toast,
  confirmDialog, downloadFile, pickFile,
} from '../dom.js';
import { money, parseMoney, centsToInput, dateLabel, monthLabel, plural } from '../format.js';
import { categoryName, categoryOptions, incomeCategoryOptions, uid, applyEdits, slugify, usedCategoryIds } from '../store.js';
import {
  monthOf, moneyActivity, activityTotals, spendingBreakdown, incomeBreakdown, toPaySoon, billMonthToPay, addDays, frequentMerchants, frequentCategories,
} from '../finance.js';
import {
  decodeText, parseCSV, guessColumns, guessDateFormat, hasHeaderRow, toCSV, guessCategory, categoryHistory,
} from '../csv.js';
import { buildImport, applyImport, undoImport, importChoices, choiceOf, retarget, namesMatch } from '../bankimport.js';
import { card, empty, stat } from './common.js';
import { donutChart, pieSlices } from '../charts.js';
import {
  KIND_LABELS, activityDays, activityText, billPaymentDialog, contributionDialog, debtPaymentDialog, markBillPaid,
} from './activity.js';
import { recordPaymentDialog } from './debts.js';

// Filters persist while you move between months and pages.
const filters = { text: '', category: '', type: '', scope: 'month' };
// The breakdown chart's choices persist the same way.
const breakdown = { mode: 'out', bills: false };
const PAGE_SIZE = 150;

function defaultDate(ctx) {
  return ctx.month === monthOf(ctx.today) ? ctx.today : `${ctx.month}-01`;
}

const DEFAULT_CATEGORIES = ['groceries', 'dining', 'transportation', 'shopping', 'entertainment', 'personal'];

/**
 * A "+ New" chip that turns into a name box, for adding a category or income type
 * without leaving the dialog. onAdd(name) saves it and returns the new id.
 */
function newCategoryChip(label, onAdd) {
  const wrap = h('span', { class: 'new-category' });
  const showButton = () => fill(wrap, h('button', {
    type: 'button',
    class: 'chip chip-new',
    onclick: () => {
      const name = input({ class: 'input input-sm', maxlength: 40, placeholder: label, 'aria-label': label });
      const save = () => {
        const value = name.value.trim();
        if (value) onAdd(value.slice(0, 40));
        showButton();
      };
      name.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); save(); }
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); showButton(); }
      });
      fill(wrap, name,
        h('button', { type: 'button', class: 'btn btn-sm', onclick: save }, 'Add'),
        h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: showButton }, 'Cancel'));
      name.focus();
    },
  }, icon('plus'), 'New'));
  showButton();
  return wrap;
}

/**
 * Add (quickly) or edit a transaction. The amount comes first; the places you buy from
 * most fill in a description and category with one tap, and the category is guessed
 * from what you type. Paying a bill or a debt points you to marking it paid instead,
 * so it isn't counted twice.
 */
export function transactionDialog(ctx, existing) {
  const { data, today } = ctx;
  // A purchase split across categories is edited as a whole: its parts share a splitId.
  const group = existing?.splitId ? data.transactions.filter((t) => t.splitId === existing.splitId) : existing ? [existing] : [];
  const groupIds = new Set(group.map((t) => t.id));
  const first = group.find((t) => t.id === existing?.id) || existing;
  const tx = existing
    ? { ...first, amount: group.reduce((total, t) => total + t.amount, 0) }
    : { type: 'expense', amount: null, date: defaultDate(ctx), categoryId: 'other', note: '' };
  const before = existing ? structuredClone(existing) : null; // to save only what the user changes
  let type = tx.type;
  let categoryChosen = Boolean(existing); // stop guessing once the user picks one
  const amount = moneyInput({ name: 'amount', required: true, class: 'input input-money input-hero', 'aria-label': 'Amount', value: tx.amount != null ? centsToInput(Math.abs(tx.amount)) : '' });
  const date = input({ type: 'date', name: 'date', required: true, value: tx.date });
  const note = input({ name: 'note', maxlength: 140, placeholder: 'e.g. Rema 1000', autocomplete: 'off', value: tx.note });
  const category = select(categoryOptions(data), tx.type === 'income' ? 'other' : tx.categoryId, { name: 'category', 'aria-label': 'Category' });
  const refund = checkbox('This is a refund (it reduces spending in this category)', tx.type === 'expense' && tx.amount < 0);
  const ids = new Set(data.categories.map((c) => c.id));
  const history = categoryHistory(data.transactions);

  // Category chips: the ones you use most, then common ones, plus the full list.
  const top = [...new Set([...frequentCategories(data.transactions, today), ...DEFAULT_CATEGORIES])].filter((id) => ids.has(id)).slice(0, 6);
  const chipRow = h('div', { class: 'chips', role: 'group', 'aria-label': 'Common categories' });
  // A category added here is saved right away, picked, and shown first among the chips.
  const addCategory = (name) => {
    const id = slugify(name, usedCategoryIds(ctx.data));
    ctx.update((d) => { d.categories.push({ id, name, kind: 'want' }); });
    ids.add(id);
    category.append(h('option', { value: id }, name));
    category.value = id;
    categoryChosen = true;
    top.unshift(id);
    if (top.length > 6) top.pop();
    renderChips();
    toast(`Added the category "${name}".`);
  };
  const newCategory = newCategoryChip('New category name', addCategory);
  const renderChips = () => fill(chipRow, top.map((id) => h('button', {
    type: 'button',
    class: ['chip', category.value === id && 'active'],
    'aria-pressed': String(category.value === id),
    onclick: () => { category.value = id; categoryChosen = true; renderChips(); },
  }, categoryName(data, id))), newCategory);

  // Income type (Vipps, birthday money, ...): all of them as chips, plus "+ New".
  let incomeType = tx.type === 'income' ? tx.categoryId : 'income';
  const incomeChips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Income type' });
  const addIncomeType = (name) => {
    const id = slugify(name, usedCategoryIds(ctx.data), 'in-');
    ctx.update((d) => {
      const list = d.incomeCategories;
      // New types go before "Other income", which stays last.
      const at = list.findIndex((c) => c.id === 'income');
      list.splice(at < 0 ? list.length : at, 0, { id, name });
    });
    incomeType = id;
    renderIncomeChips();
    toast(`Added the income type "${name}".`);
  };
  const newIncomeType = newCategoryChip('New income type', addIncomeType);
  const renderIncomeChips = () => fill(incomeChips, incomeCategoryOptions(ctx.data).map(([id, name]) => h('button', {
    type: 'button',
    class: ['chip', incomeType === id && 'active'],
    'aria-pressed': String(incomeType === id),
    onclick: () => { incomeType = id; renderIncomeChips(); },
  }, name)), newIncomeType);
  renderIncomeChips();
  const incomeField = h('div', { class: 'field full' }, h('span', { class: 'field-label' }, 'Income type'), incomeChips);
  category.addEventListener('change', () => { categoryChosen = true; renderChips(); });
  renderChips();

  // One-tap places (new expenses only).
  const picks = existing ? [] : frequentMerchants(data.transactions, today);
  const pickRow = picks.length ? h('div', { class: 'chips', role: 'group', 'aria-label': 'Places you buy from often' },
    picks.map((m) => h('button', {
      type: 'button',
      class: 'chip chip-pick',
      onclick: () => {
        note.value = m.note;
        if (ids.has(m.categoryId)) { category.value = m.categoryId; categoryChosen = true; renderChips(); }
        checkPayment();
        amount.focus();
      },
    }, m.note))) : null;

  // Paying a bill or a debt? Point to the way that keeps it from being counted twice.
  const paymentHint = h('div');
  const checkPayment = () => {
    const text = note.value.trim();
    const bill = text && type === 'expense' ? data.bills.find((b) => billMonthToPay(b, today) && namesMatch(b.name, text)) : null;
    const key = bill ? billMonthToPay(bill, today) : null;
    const debt = text && type === 'expense' && !bill ? data.debts.find((d) => d.balance > 0 && namesMatch(d.name, text)) : null;
    fill(paymentHint, bill
      ? h('div', { class: 'callout info' }, icon('info'), h('div',
        h('strong', `Paying ${bill.name}?`),
        h('span', `Mark it paid${key !== monthOf(today) ? ` for ${monthLabel(key)}` : ''} instead: it shows here too and isn't counted twice. `),
        h('button', { type: 'button', class: 'btn btn-sm', onclick: () => { dlg.close(); markBillPaid(ctx, bill.id, key); } }, `Mark ${bill.name} paid`)))
      : debt
        ? h('div', { class: 'callout info' }, icon('info'), h('div',
          h('strong', `Paying ${debt.name}?`),
          h('span', 'Record it as a debt payment, so it comes off the balance. '),
          h('button', { type: 'button', class: 'btn btn-sm', onclick: () => { dlg.close(); recordPaymentDialog(ctx, debt.id); } }, 'Record payment')))
        : null);
  };
  note.addEventListener('input', () => {
    if (!categoryChosen && type === 'expense') {
      const guess = guessCategory(note.value, history, ids);
      if (guess !== 'other' || note.value.trim() === '') { category.value = guess; renderChips(); }
    }
    checkPayment();
  });

  const dateChips = h('div', { class: 'chips' },
    [['Today', today], ['Yesterday', addDays(today, -1)]].map(([label, value]) => h('button', {
      type: 'button',
      class: ['chip', date.value === value && 'active'],
      onclick: (e) => {
        date.value = value;
        for (const chip of dateChips.children) chip.classList.toggle('active', chip === e.currentTarget);
      },
    }, label)));
  date.addEventListener('change', () => { for (const chip of dateChips.children) chip.classList.remove('active'); checkPayment(); });

  const categoryField = h('div', { class: 'field full' },
    h('span', { class: 'field-label' }, 'Category'), chipRow, category);

  // Split: the first category gets whatever the other parts leave of the total.
  let parts = group.length > 1 ? group.filter((t) => t !== first).map((t) => ({ categoryId: t.categoryId, amount: t.amount })) : null;
  const splitHost = h('div', { class: 'field full split' });
  const splitToggle = h('button', { type: 'button', class: 'link-btn split-toggle' }, 'Split across categories');
  const totalCents = () => Math.abs(parseMoney(amount.value) ?? 0);
  const partCents = () => (parts || []).reduce((total, p) => total + (p.amount || 0), 0);
  const restLine = h('span', { class: 'num strong' });
  const restNote = h('p', { class: 'field-hint' });
  const updateRest = () => {
    const rest = totalCents() - partCents();
    restLine.textContent = money(Math.max(0, rest));
    restNote.textContent = rest <= 0 && totalCents() ? `The other parts add up to ${money(partCents())}, which leaves nothing for the first category.` : '';
    restNote.classList.toggle('neg', rest <= 0 && Boolean(totalCents()));
  };
  const renderSplit = () => {
    const on = Boolean(parts);
    categoryField.hidden = on || type !== 'expense';
    splitToggle.hidden = on || type !== 'expense' || refund.box.checked;
    splitHost.hidden = !on || type !== 'expense';
    if (!on) { splitHost.replaceChildren(); return; }
    const firstSelect = select(categoryOptions(data), category.value, { 'aria-label': 'First category' });
    firstSelect.addEventListener('change', () => { category.value = firstSelect.value; categoryChosen = true; renderChips(); });
    const rows = parts.map((p, i) => {
      const pick = select(categoryOptions(data), p.categoryId, { 'aria-label': `Category ${i + 2}` });
      pick.addEventListener('change', () => { p.categoryId = pick.value; });
      const value = moneyInput({ class: 'input input-money', 'aria-label': `Amount ${i + 2}`, value: p.amount ? centsToInput(p.amount) : '', placeholder: '0' });
      value.addEventListener('input', () => { p.amount = Math.abs(parseMoney(value.value) ?? 0); updateRest(); });
      return h('div', { class: 'split-row' }, pick, value,
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Remove category ${i + 2}`, onclick: () => {
          parts.splice(i, 1);
          if (!parts.length) parts = null;
          renderSplit();
        } }, icon('x')));
    });
    splitHost.replaceChildren(
      h('span', { class: 'field-label' }, 'Split across categories'),
      h('div', { class: 'split-row' }, firstSelect, h('span', { class: 'split-rest' }, restLine, h('span', { class: 'tiny muted' }, 'the rest')), h('span', { class: 'icon-btn-space' })),
      ...rows,
      restNote,
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn btn-sm', onclick: () => { parts.push({ categoryId: 'other', amount: 0 }); renderSplit(); [...splitHost.querySelectorAll('.split-row .input-money')].pop()?.focus(); } }, icon('plus'), 'Add a category'),
        h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => { parts = null; renderSplit(); } }, 'Don\'t split')));
    updateRest();
  };
  splitToggle.addEventListener('click', () => {
    parts = [{ categoryId: top.find((id) => id !== category.value) || 'other', amount: 0 }];
    renderSplit();
    splitHost.querySelector('.input-money')?.focus();
  });
  amount.addEventListener('input', updateRest);
  refund.box.addEventListener('change', () => { if (refund.box.checked) parts = null; renderSplit(); });
  const incomeHint = h('p', { class: 'field-hint' },
    'Use this for one-off income like Vipps, a gift or a tax refund. Your regular paycheck is already counted from Bills & income.');
  const sync = () => {
    categoryField.hidden = type !== 'expense';
    refund.el.hidden = type !== 'expense';
    renderSplit();
    incomeHint.hidden = type !== 'income';
    incomeField.hidden = type !== 'income';
    if (pickRow) pickRow.hidden = type !== 'expense';
    checkPayment();
  };
  sync();
  const error = errorText();
  const form = h('form', { class: 'stack quick-add', novalidate: true },
    segmented('tx-type', [['expense', 'Expense'], ['income', 'Income']], type, (v) => { type = v; sync(); }),
    amount,
    h('div', { class: 'field full' }, h('span', { class: 'field-label' }, 'What for'), note, pickRow),
    paymentHint,
    categoryField,
    incomeField,
    splitToggle,
    splitHost,
    h('div', { class: 'field full' }, h('span', { class: 'field-label' }, 'Date'), h('div', { class: 'row date-row' }, dateChips, date)),
    refund.el,
    incomeHint,
    error,
    h('div', { class: 'modal-actions' },
      existing ? h('button', {
        type: 'button',
        class: 'btn btn-danger left',
        onclick: () => {
          const kept = group.map((t) => ({ ...t }));
          ctx.update((d) => { d.transactions = d.transactions.filter((t) => !groupIds.has(t.id)); });
          dlg.close();
          toast('Transaction deleted.', 'info', 0, {
            label: 'Undo',
            run: () => ctx.update((d) => { for (const t of kept) if (!d.transactions.some((x) => x.id === t.id)) d.transactions.push(t); }),
          });
        },
      }, icon('trash'), 'Delete') : null,
      h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Cancel'),
      h('button', { type: 'submit', class: 'btn btn-primary' }, existing ? 'Save' : 'Add')));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const cents = Math.abs(parseMoney(amount.value) ?? 0);
    if (!cents) {
      error.textContent = 'Enter an amount greater than zero.';
      amount.focus();
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date.value)) {
      error.textContent = 'Choose a date.';
      return;
    }
    const splitting = type === 'expense' && parts && parts.length > 0;
    if (splitting) {
      const rest = cents - partCents();
      if (parts.some((p) => !p.amount)) {
        error.textContent = 'Enter an amount for every category, or remove the ones you don\'t need.';
        return;
      }
      if (rest <= 0) {
        error.textContent = 'The parts add up to the whole amount or more. Make the total bigger or the parts smaller.';
        return;
      }
    }
    const record = {
      id: existing?.id || uid(),
      date: date.value,
      type,
      amount: type === 'expense' && refund.box.checked ? -cents : splitting ? cents - partCents() : cents,
      categoryId: type === 'income' ? incomeType : category.value,
      note: note.value.trim().slice(0, 140),
    };
    // A split (or a split being undone) replaces the whole group at once.
    const wasSplit = group.length > 1;
    let records = [record];
    if (splitting) {
      const spareIds = group.filter((t) => t.id !== record.id).map((t) => t.id);
      const splitId = existing?.splitId || uid();
      record.splitId = splitId;
      records = [record, ...parts.map((p) => ({ ...record, id: spareIds.shift() || uid(), amount: p.amount, categoryId: p.categoryId }))];
    }
    ctx.update((d) => {
      if (splitting || wasSplit) {
        d.transactions = d.transactions.filter((t) => !groupIds.has(t.id) && t.id !== record.id);
        d.transactions.push(...records);
        return;
      }
      const index = d.transactions.findIndex((t) => t.id === record.id);
      if (index >= 0) d.transactions[index] = applyEdits(d.transactions[index], before, record);
      else d.transactions.push(record);
    });
    dlg.close();
    if (existing) {
      toast('Transaction saved.');
    } else if (splitting) {
      toast(`Added ${money(cents)} split across ${records.length} categories.`, 'info', 0, {
        label: 'Undo',
        run: () => ctx.update((d) => { d.transactions = d.transactions.filter((t) => t.splitId !== record.splitId); }),
      });
    } else {
      const what = categoryName(ctx.data, record.categoryId);
      toast(`Added ${money(record.amount)} · ${what}.`, 'info', 0, {
        label: 'Undo',
        run: () => ctx.update((d) => { d.transactions = d.transactions.filter((t) => t.id !== record.id); }),
      });
    }
  });
  const dlg = modal(existing ? 'Edit transaction' : 'Add transaction', form);
  if (!existing) amount.focus();
}

/** Opens the right editor for an entry in the activity list. */
export function openActivity(ctx, entry) {
  if (entry.kind === 'expense' || entry.kind === 'income') {
    const t = ctx.data.transactions.find((x) => x.id === entry.id);
    if (t) transactionDialog(ctx, t);
  } else if (entry.kind === 'bill') billPaymentDialog(ctx, entry.id, entry.month);
  else if (entry.kind === 'debt') debtPaymentDialog(ctx, entry.id, entry.paymentId);
  else contributionDialog(ctx, entry.id, entry.contributionId);
}

function monthRange(key) {
  return { from: `${key}-01`, to: `${key}-31` };
}

/**
 * Bills and debt payments to pay soon, each one tap from done: this month's unpaid
 * ones, and next month's bills due within a month, for paying ahead.
 */
function stillToPay(ctx) {
  const { data, today } = ctx;
  const key = monthOf(today);
  const due = toPaySoon(data, today);
  if (!due.length) return null;
  const total = due.reduce((sum, p) => sum + p.amount, 0);
  return card('To pay soon', `${plural(due.length, 'payment')} · ${money(total)}. Tick them off when you pay, even early, and they show up below.`,
    h('div', { class: 'list' }, due.map((p) => h('div', { class: 'list-item' },
      h('div', { class: 'grow' },
        h('div', { class: 'title' }, p.name),
        h('div', { class: 'meta' },
          p.date < today ? `Was due ${dateLabel(p.date)}` : p.date === today ? 'Due today' : `Due ${dateLabel(p.date, { weekday: true })}`,
          p.month !== key ? ` · for ${monthLabel(p.month)}` : '',
          p.kind === 'debt' ? ' · minimum payment' : '',
          p.autopay ? ' · Autopay' : '')),
      h('span', { class: 'num strong' }, money(p.amount)),
      p.kind === 'bill'
        ? h('button', { type: 'button', class: 'btn btn-sm', 'aria-label': `${p.name} paid`, onclick: () => markBillPaid(ctx, p.id, p.month) }, icon('check'), 'Paid')
        : h('button', { type: 'button', class: 'btn btn-sm', 'aria-label': `Record payment to ${p.name}`, onclick: () => recordPaymentDialog(ctx, p.id) }, 'Record')))));
}

/**
 * The month as a donut: where the money went (by category) or where it came from
 * (by income type). Tapping a name in the legend lists just those entries below.
 * On a computer it is a card; on a phone (compact) it sits in the folded totals line.
 */
function breakdownCard(ctx, pick, { compact = false } = {}) {
  const { data, month } = ctx;
  const host = h('div', { class: 'tx-chart-body' });
  const title = h(compact ? 'h3' : 'h2', { class: compact ? 'tx-chart-title' : null });
  const billsBox = checkbox('Include bills', breakdown.bills);
  const render = () => {
    const out = breakdown.mode === 'out';
    title.textContent = out ? 'Where your money went' : 'Where your money came from';
    billsBox.el.hidden = !out;
    const rows = (out ? spendingBreakdown(data, month, { bills: breakdown.bills }) : incomeBreakdown(data.transactions, month))
      .map((r) => ({ ...r, name: categoryName(data, r.id) }));
    const note = out
      ? `${breakdown.bills ? 'Spending and bills marked paid' : 'Day-to-day spending'} in ${monthLabel(month)}, by category.`
      : `One-off income in ${monthLabel(month)}, by type. Your regular pay is under Bills & income.`;
    fill(host,
      h('p', { class: 'small muted' }, note),
      rows.length
        ? donutChart({
          slices: pieSlices(rows),
          format: (v) => money(v, { whole: true }),
          centerLabel: out ? 'spent' : 'came in',
          label: `${title.textContent}, ${monthLabel(month)}: ${rows.map((r) => `${r.name} ${money(r.value)}`).join('; ')}`,
          onPick: (slice) => pick(slice.id, out),
        })
        : h('p', { class: 'empty' }, out ? `No spending in ${monthLabel(month)} yet.` : `No one-off income in ${monthLabel(month)} yet.`));
  };
  billsBox.box.addEventListener('change', () => { breakdown.bills = billsBox.box.checked; render(); });
  const controls = h('div', { class: 'row between tx-chart-controls' },
    segmented(compact ? 'tx-breakdown-phone' : 'tx-breakdown', [['out', 'Money out'], ['in', 'Money in']], breakdown.mode, (v) => { breakdown.mode = v; render(); }),
    billsBox.el);
  render();
  return compact
    ? h('div', { class: 'tx-chart-phone' }, title, controls, host)
    : h('section', { class: 'card tx-chart' }, h('div', { class: 'card-head' }, title), controls, host);
}

export function transactionsView(ctx) {
  const { data, month } = ctx;
  const listHost = h('div');
  let shown = PAGE_SIZE;

  function matching() {
    const needle = filters.text.trim().toLowerCase();
    const range = filters.scope === 'all' ? {} : monthRange(month);
    return moneyActivity(data, range)
      .filter((e) => !filters.type || e.kind === filters.type)
      .filter((e) => !filters.category || e.categoryId === filters.category)
      .filter((e) => !needle || activityText(data, e).includes(needle));
  }

  function renderList() {
    const rows = matching();
    const totals = activityTotals(rows);
    const parts = [
      ['Spent', totals.spent], ['Bills', totals.bills], ['Debt', totals.debt], ['Saved', totals.saved], ['One-off income', totals.income],
    ].filter(([, v]) => v !== 0);
    const summary = h('p', { class: 'small muted tx-count' },
      plural(rows.length, 'entry', 'entries'),
      parts.length ? ` · ${parts.map(([label, v]) => `${label} ${money(v)}`).join(' · ')}` : '');
    if (!rows.length) {
      const anything = moneyActivity(data, filters.scope === 'all' ? {} : monthRange(month)).length > 0;
      fill(listHost, anything
        ? h('p', { class: 'empty' }, 'Nothing matches your filters.')
        : empty(filters.scope === 'all' ? 'No transactions yet.' : `Nothing in ${monthLabel(month)} yet.`, 'Add a transaction', () => transactionDialog(ctx)));
      return;
    }
    const visible = rows.slice(0, shown);
    fill(listHost,
      summary,
      activityDays(ctx, visible, (entry) => openActivity(ctx, entry), { year: filters.scope === 'all' }),
      rows.length > visible.length ? h('div', { class: 'row', style: { justifyContent: 'center', marginTop: '12px' } },
        h('button', {
          type: 'button',
          class: 'btn',
          onclick: () => { shown += PAGE_SIZE; renderList(); },
        }, `Show more (${rows.length - visible.length} left)`)) : null);
  }

  const search = input({ type: 'search', placeholder: 'Search', value: filters.text, 'aria-label': 'Search transactions', class: 'input grow' });
  search.addEventListener('input', () => { filters.text = search.value; shown = PAGE_SIZE; renderList(); });
  const typeFilter = select([['', 'Everything'], ...Object.entries(KIND_LABELS).map(([k, label]) => [k, k === 'bill' ? 'Bills' : k === 'debt' ? 'Debt payments' : label])],
    filters.type, { 'aria-label': 'Show' });
  typeFilter.addEventListener('change', () => { filters.type = typeFilter.value; shown = PAGE_SIZE; renderList(); });
  const categoryFilter = select([
    ['', 'All categories'], ...categoryOptions(data),
    ...incomeCategoryOptions(data).map(([id, name]) => [id, `Income: ${name}`]),
  ], filters.category, { 'aria-label': 'Filter by category' });
  categoryFilter.addEventListener('change', () => { filters.category = categoryFilter.value; shown = PAGE_SIZE; renderList(); });
  const scopeFilter = select([['month', monthLabel(month)], ['all', 'All months']], filters.scope, { 'aria-label': 'Which months' });
  scopeFilter.addEventListener('change', () => { filters.scope = scopeFilter.value; shown = PAGE_SIZE; renderList(); });

  // The month at a glance: every way money left (or came in) this month.
  const totals = activityTotals(moneyActivity(data, monthRange(month)));
  const glanceStats = () => h('div', { class: 'kpis kpis-compact' },
    stat('Spent', money(totals.spent), 'Day-to-day spending'),
    stat('Bills paid', money(totals.bills), 'Marked paid'),
    stat('Debt payments', money(totals.debt), 'Recorded'),
    stat('Saved', money(totals.saved), 'Moved to goals'));
  // On a phone the totals fold into one line (tap to open), so the list comes first.
  const glance = h('div', { class: 'tx-glance' }, glanceStats());
  const glanceLine = h('details', { class: 'tx-glance-line' },
    h('summary', {},
      h('span', { class: 'strong' }, `Spent ${money(totals.spent, { whole: true })}`),
      [['Bills', totals.bills], ['Debt', totals.debt], ['Saved', totals.saved]]
        .filter(([, v]) => v).map(([label, v]) => ` · ${label} ${money(v, { whole: true })}`)),
    glanceStats(),
    breakdownCard(ctx, (id, out) => pick(id, out), { compact: true }));

  // A name tapped in the chart's legend: list this month's entries in it.
  const listCard = h('div', { class: 'tx-list' });
  const pick = (categoryId, out) => {
    filters.category = categoryId;
    filters.type = out ? '' : 'income';
    filters.scope = 'month';
    categoryFilter.value = categoryId;
    typeFilter.value = filters.type;
    scopeFilter.value = 'month';
    shown = PAGE_SIZE;
    renderList();
    glanceLine.open = false;
    listCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  listCard.append(card(null, null,
    h('div', { class: 'toolbar' }, search, typeFilter, categoryFilter, scopeFilter),
    listHost));
  renderList();
  return h('div', { class: 'stack-lg tx-page' },
    glance,
    h('div', { class: 'row between tx-actions' },
      h('p', { class: 'small muted tx-intro', style: { maxWidth: '46ch' } }, 'Spending, one-off income, bills you\'ve marked paid, debt payments and savings, all in one place.'),
      glanceLine,
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn', onclick: () => importDialog(ctx) }, icon('upload'), 'Import CSV'),
        h('button', { type: 'button', class: 'btn', onclick: () => exportActivity(data) }, icon('download'), 'Export'),
        h('button', { type: 'button', class: 'btn btn-primary', onclick: () => transactionDialog(ctx) }, icon('plus'), 'Add'))),
    month === monthOf(ctx.today) ? h('div', { class: 'tx-due' }, stillToPay(ctx)) : null,
    breakdownCard(ctx, pick),
    listCard);
}

function exportActivity(data) {
  const all = moneyActivity(data);
  if (!all.length) {
    toast('There is nothing to export yet.');
    return;
  }
  const rows = [['Date', 'Type', 'Category', 'Description', 'Amount']];
  for (const e of [...all].reverse()) {
    const description = [e.title, e.note].filter(Boolean).join(' - ');
    // As before: amounts are positive, the Type column says which way the money went.
    rows.push([e.date, KIND_LABELS[e.kind], e.categoryId ? categoryName(data, e.categoryId) : '', description, Number((e.amount / 100).toFixed(2))]);
  }
  downloadFile(`budget-vault-transactions-${new Date().toISOString().slice(0, 10)}.csv`, toCSV(rows), 'text/csv');
  toast('Exported. Note: the CSV file is not encrypted.');
}

// ---------- CSV import wizard ----------

async function importDialog(ctx) {
  const file = await pickFile('.csv,text/csv,text/plain');
  if (!file) return;
  if (file.size > 5 * 1024 * 1024) {
    toast('That file is larger than 5 MB. Export a shorter date range from your bank.', 'error');
    return;
  }
  const rows = parseCSV(decodeText(await file.arrayBuffer()));
  if (rows.length < 1) {
    toast("That file doesn't contain any rows.", 'error');
    return;
  }
  const width = Math.max(...rows.slice(0, 50).map((r) => r.length));
  const header = hasHeaderRow(rows) ? rows[0] : null;
  const guess = guessColumns(header || []);
  const sample = rows.slice(header ? 1 : 0);
  const columnOptions = Array.from({ length: width }, (_, i) => [String(i), header?.[i] ? `${header[i]}` : `Column ${i + 1}`]);
  const negatives = sample.slice(0, 200).filter((r) => (parseMoney(r[guess.amount]) ?? 0) < 0).length;

  const col = (index, fallback) => Math.max(0, Math.min(index >= 0 ? index : fallback, width - 1));
  const mapping = {
    hasHeader: Boolean(header),
    date: col(guess.date, 0),
    description: col(guess.description, 1),
    amountMode: guess.amount < 0 && guess.debit >= 0 && guess.credit >= 0 ? 'split' : 'single',
    amount: col(guess.amount, 2),
    debit: col(guess.debit, 2),
    credit: col(guess.credit, 3),
    dateFormat: guessDateFormat(sample.slice(0, 50).map((r) => r[guess.date >= 0 ? guess.date : 0])),
    signMode: negatives > sample.slice(0, 200).length / 2 ? 'negative-is-spending' : 'positive-is-spending',
  };

  const body = h('div', { class: 'stack' });
  const dlg = modal(`Import ${file.name}`, body, { wide: true });

  function mappingStep() {
    const selects = {};
    const pick = (key, label) => {
      selects[key] = select(columnOptions, String(mapping[key]));
      selects[key].addEventListener('change', () => { mapping[key] = Number(selects[key].value); });
      return field(label, selects[key]);
    };
    const headerBox = checkbox('The first row is a header', mapping.hasHeader);
    headerBox.box.addEventListener('change', () => { mapping.hasHeader = headerBox.box.checked; });
    const singleFields = h('div', { class: 'form-grid' },
      pick('amount', 'Amount column'),
      field('In this file, spending is…', (() => {
        const el = select([
          ['negative-is-spending', 'Negative numbers (most bank accounts)'],
          ['positive-is-spending', 'Positive numbers (most credit cards)'],
        ], mapping.signMode);
        el.addEventListener('change', () => { mapping.signMode = el.value; });
        return el;
      })()));
    const splitFields = h('div', { class: 'form-grid' }, pick('debit', 'Money out (debit) column'), pick('credit', 'Money in (credit) column'));
    const syncMode = () => {
      singleFields.hidden = mapping.amountMode !== 'single';
      splitFields.hidden = mapping.amountMode !== 'split';
    };
    syncMode();
    const dateFormat = select([['MDY', 'Month/Day/Year (US)'], ['DMY', 'Day/Month/Year']], mapping.dateFormat);
    dateFormat.addEventListener('change', () => { mapping.dateFormat = dateFormat.value; });
    const preview = h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
      h('tbody', {}, rows.slice(0, 4).map((r) => h('tr', {}, Array.from({ length: width }, (_, i) => h('td', { class: 'small' }, r[i] ?? '')))))));

    body.replaceChildren(
      h('p', { class: 'muted small' }, 'Tell us which columns hold what. Everything stays on this device until it is encrypted and saved.'),
      h('div', { class: 'card', style: { padding: '8px 12px' } }, h('p', { class: 'tiny muted' }, 'First rows of your file'), preview),
      headerBox.el,
      h('div', { class: 'form-grid' }, pick('date', 'Date column'), pick('description', 'Description column')),
      field('Date format', dateFormat),
      segmented('amount-mode', [['single', 'One amount column'], ['split', 'Separate money in / out columns']], mapping.amountMode,
        (v) => { mapping.amountMode = v; syncMode(); }),
      singleFields,
      splitFields,
      h('div', { class: 'modal-actions' },
        h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Cancel'),
        h('button', { type: 'button', class: 'btn btn-primary', onclick: reviewStep }, 'Review transactions')));
  }

  function reviewStep() {
    const proposal = buildImport(rows, {
      ...mapping,
      amount: mapping.amountMode === 'single' ? mapping.amount : -1,
      debit: mapping.amountMode === 'split' ? mapping.debit : -1,
      credit: mapping.amountMode === 'split' ? mapping.credit : -1,
    }, ctx.data);
    const valid = proposal.filter((p) => p.valid);
    const invalid = proposal.length - valid.length;
    const summary = h('p', { class: 'import-summary' });
    const importBtn = h('button', { type: 'button', class: 'btn btn-primary' });
    const describe = (counts) => [
      [counts.expense, 'purchase', 'purchases'],
      [counts.income, 'income entry', 'income entries'],
      [counts.bill, 'bill paid', 'bills paid'],
      [counts.debt, 'debt payment'],
      [counts.saving, 'savings entry', 'savings entries'],
      [counts.pay, 'payday', 'paydays'],
    ].filter(([n]) => n > 0).map(([n, one, many]) => plural(n, one, many)).join(', ');
    const refresh = () => {
      const counts = { expense: 0, income: 0, bill: 0, debt: 0, saving: 0, pay: 0 };
      for (const p of valid) if (p.include) counts[p.action] += 1;
      const n = Object.values(counts).reduce((a, b) => a + b, 0);
      const skipped = valid.length - n;
      fill(summary,
        n ? h('strong', describe(counts)) : h('strong', 'Nothing selected'),
        skipped ? ` · ${skipped} skipped` : '');
      importBtn.textContent = n ? `Import ${plural(n, 'row')}` : 'Import';
      importBtn.disabled = n === 0;
    };
    const options = categoryOptions(ctx.data);
    const tableRows = valid.map((p) => {
      const tr = h('tr', { class: p.include ? '' : 'excluded' });
      const reason = h('div', { class: 'tiny muted' });
      const box = h('input', { type: 'checkbox', checked: p.include, 'aria-label': `Import ${p.note}` });
      const kind = select(importChoices(p, ctx.data), choiceOf(p), { class: 'select input-sm', 'aria-label': `Import ${p.note} as` });
      const category = select(options, p.type === 'income' ? 'other' : p.categoryId, { class: 'select input-sm', 'aria-label': 'Category' });
      const show = () => {
        box.checked = p.include;
        tr.className = p.include ? '' : 'excluded';
        reason.textContent = p.reason;
        category.hidden = p.action !== 'expense';
        refresh();
      };
      box.addEventListener('change', () => { p.include = box.checked; show(); });
      kind.addEventListener('change', () => { retarget(p, kind.value, ctx.data); show(); });
      category.addEventListener('change', () => { p.categoryId = category.value; });
      // The c-* classes let a phone lay each row out as a card (see .table.review).
      tr.append(
        h('td', { class: 'c-box' }, box),
        h('td', { class: 'c-date nowrap small' }, dateLabel(p.date, { year: true })),
        h('td', { class: 'c-desc' }, h('div', p.note || '—'), reason),
        h('td', { class: ['c-amt', 'r', p.type === 'income' ? 'pos' : ''] }, p.type === 'income' ? `+${money(p.amount)}` : money(p.amount)),
        h('td', { class: 'c-cat' }, h('div', { class: 'import-as' }, kind, category)));
      show();
      return tr;
    });
    refresh();
    importBtn.addEventListener('click', () => {
      const chosen = valid.filter((p) => p.include);
      let receipt;
      ctx.update((d) => { receipt = applyImport(d, chosen, uid); });
      dlg.close();
      toast(`Imported: ${describe(receipt.counts)}.`, 'info', 0, {
        label: 'Undo',
        run: () => {
          ctx.update((d) => undoImport(d, receipt));
          toast('Import undone.');
        },
      });
    });
    fill(body,
      summary,
      h('p', { class: 'small muted' }, 'Untick anything you don\'t want and fix what each row is. Payments to your bills, debts and savings goals are recognized and tick them off; the next import remembers what you choose here.'),
      invalid ? h('div', { class: 'callout warning' }, icon('alert'), h('div', `${plural(invalid, 'row')} couldn't be read and will be skipped. If that's most of the file, go back and check the column choices.`)) : null,
      h('div', { class: 'table-wrap' }, h('table', { class: 'table review' },
        h('thead', {}, h('tr', {}, h('th', h('span', { class: 'sr-only' }, 'Import')), h('th', 'Date'), h('th', 'Description'), h('th', { class: 'r' }, 'Amount'), h('th', 'Import as'))),
        h('tbody', {}, tableRows))),
      h('div', { class: 'modal-actions' },
        h('button', { type: 'button', class: 'btn left', onclick: mappingStep }, 'Back'),
        h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Cancel'),
        importBtn));
  }

  mappingStep();
}

export async function deleteAllTransactions(ctx) {
  const ok = await confirmDialog({
    title: 'Delete all transactions?',
    message: `This removes all ${ctx.data.transactions.length} transactions. Bills, debts and goals are kept.`,
    confirmLabel: 'Delete transactions',
    danger: true,
    typeToConfirm: 'DELETE',
  });
  if (!ok) return;
  ctx.update((d) => { d.transactions = []; });
  toast('All transactions deleted.');
}

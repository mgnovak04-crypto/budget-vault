import {
  h, fill, icon, modal, field, input, moneyInput, select, segmented, checkbox, errorText, toast,
  confirmDialog, downloadFile, pickFile,
} from '../dom.js';
import { money, parseMoney, centsToInput, dateLabel, monthLabel, plural } from '../format.js';
import { categoryName, categoryOptions, uid, applyEdits } from '../store.js';
import { monthOf } from '../finance.js';
import { decodeText, parseCSV, guessColumns, guessDateFormat, hasHeaderRow, buildImport, toCSV } from '../csv.js';
import { card, empty } from './common.js';

// Filters persist while you move between months.
const filters = { text: '', category: '', type: '' };

function defaultDate(ctx) {
  return ctx.month === monthOf(ctx.today) ? ctx.today : `${ctx.month}-01`;
}

/** Add or edit a single transaction. */
export function transactionDialog(ctx, existing) {
  const { data } = ctx;
  const tx = existing || { type: 'expense', amount: null, date: defaultDate(ctx), categoryId: 'other', note: '' };
  const before = existing ? structuredClone(existing) : null; // to save only what the user changes
  let type = tx.type;
  const amount = moneyInput({ name: 'amount', required: true, value: tx.amount != null ? centsToInput(Math.abs(tx.amount)) : '' });
  const date = input({ type: 'date', name: 'date', required: true, value: tx.date });
  const category = select(categoryOptions(data), tx.categoryId === 'income' ? 'other' : tx.categoryId, { name: 'category' });
  const note = input({ name: 'note', maxlength: 140, placeholder: 'e.g. Grocery store', value: tx.note });
  const refund = checkbox('This is a refund (it reduces spending in this category)', tx.type === 'expense' && tx.amount < 0);
  const categoryField = field('Category', category);
  const incomeHint = h('p', { class: 'field-hint' },
    'Use this for one-off income like a gift, side job or tax refund. Your regular paycheck is already counted from Bills & income.');
  const sync = () => {
    categoryField.hidden = type !== 'expense';
    refund.el.hidden = type !== 'expense';
    incomeHint.hidden = type !== 'income';
  };
  sync();
  const error = errorText();
  const form = h('form', { class: 'stack', novalidate: true },
    segmented('tx-type', [['expense', 'Expense'], ['income', 'Income']], type, (v) => { type = v; sync(); }),
    h('div', { class: 'form-grid' },
      field('Amount', amount),
      field('Date', date),
      h('div', { class: 'full' }, field('Description', note)),
      categoryField),
    refund.el,
    incomeHint,
    error,
    h('div', { class: 'modal-actions' },
      existing ? h('button', {
        type: 'button',
        class: 'btn btn-danger left',
        onclick: () => {
          ctx.update((d) => { d.transactions = d.transactions.filter((t) => t.id !== existing.id); });
          dlg.close();
          toast('Transaction deleted.');
        },
      }, icon('trash'), 'Delete') : null,
      h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Cancel'),
      h('button', { type: 'submit', class: 'btn btn-primary' }, existing ? 'Save' : 'Add')));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const cents = Math.abs(parseMoney(amount.value) ?? 0);
    if (!cents) {
      error.textContent = 'Enter an amount greater than zero.';
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date.value)) {
      error.textContent = 'Choose a date.';
      return;
    }
    const record = {
      id: existing?.id || uid(),
      date: date.value,
      type,
      amount: type === 'expense' && refund.box.checked ? -cents : cents,
      categoryId: type === 'income' ? 'income' : category.value,
      note: note.value.trim().slice(0, 140),
    };
    ctx.update((d) => {
      const index = d.transactions.findIndex((t) => t.id === record.id);
      if (index >= 0) d.transactions[index] = applyEdits(d.transactions[index], before, record);
      else d.transactions.push(record);
    });
    dlg.close();
    toast(existing ? 'Transaction saved.' : 'Transaction added.');
  });
  const dlg = modal(existing ? 'Edit transaction' : 'Add transaction', form);
}

export function transactionsView(ctx) {
  const { data, month } = ctx;
  const listHost = h('div');
  const totalsHost = h('div', { class: 'row', style: { gap: '18px' } });

  function renderList() {
    const needle = filters.text.trim().toLowerCase();
    const rows = data.transactions
      .filter((t) => t.date.startsWith(month))
      .filter((t) => !filters.type || t.type === filters.type)
      .filter((t) => !filters.category || t.categoryId === filters.category)
      .filter((t) => !needle || t.note.toLowerCase().includes(needle) || categoryName(data, t.categoryId).toLowerCase().includes(needle))
      .sort((a, b) => b.date.localeCompare(a.date));
    const spent = rows.reduce((sum, t) => sum + (t.type === 'expense' ? t.amount : 0), 0);
    const earned = rows.reduce((sum, t) => sum + (t.type === 'income' ? t.amount : 0), 0);
    fill(totalsHost,
      h('span', { class: 'small' }, h('span', { class: 'muted' }, 'Spent '), h('strong', { class: 'num' }, money(spent))),
      earned ? h('span', { class: 'small' }, h('span', { class: 'muted' }, 'One-off income '), h('strong', { class: 'num pos' }, money(earned))) : null,
      h('span', { class: 'small muted' }, plural(rows.length, 'transaction')));

    if (!rows.length) {
      const anyThisMonth = data.transactions.some((t) => t.date.startsWith(month));
      listHost.replaceChildren(anyThisMonth
        ? h('p', { class: 'empty' }, 'No transactions match your filters.')
        : empty(`No transactions in ${monthLabel(month)} yet.`, 'Add a transaction', () => transactionDialog(ctx)));
      return;
    }
    const groups = [];
    for (const t of rows) {
      if (!groups.length || groups[groups.length - 1].date !== t.date) groups.push({ date: t.date, items: [] });
      groups[groups.length - 1].items.push(t);
    }
    listHost.replaceChildren(...groups.map((g) => h('div', {},
      h('div', { class: 'tx-day' }, dateLabel(g.date, { weekday: true })),
      g.items.map((t) => h('button', { type: 'button', class: 'tx-row', onclick: () => transactionDialog(ctx, t) },
        h('span', {},
          h('span', { class: 'title' }, t.note || categoryName(data, t.categoryId)),
          ' ',
          h('span', { class: ['badge', t.type === 'income' ? 'badge-good' : ''] }, t.type === 'income' ? 'Income' : categoryName(data, t.categoryId)),
          t.type === 'expense' && t.amount < 0 ? h('span', { class: 'badge badge-accent' }, 'Refund') : null),
        h('span', { class: ['amount', t.type === 'income' || t.amount < 0 ? 'pos' : ''] },
          t.type === 'income' || t.amount < 0 ? `+${money(Math.abs(t.amount))}` : money(t.amount)))))));
  }

  const search = input({ type: 'search', placeholder: 'Search descriptions', value: filters.text, 'aria-label': 'Search transactions', class: 'input grow' });
  search.addEventListener('input', () => { filters.text = search.value; renderList(); });
  const categoryFilter = select([['', 'All categories'], ...categoryOptions(data)], filters.category, { 'aria-label': 'Filter by category' });
  categoryFilter.addEventListener('change', () => { filters.category = categoryFilter.value; renderList(); });
  const typeFilter = select([['', 'Expenses & income'], ['expense', 'Expenses'], ['income', 'Income']], filters.type, { 'aria-label': 'Filter by type' });
  typeFilter.addEventListener('change', () => { filters.type = typeFilter.value; renderList(); });

  renderList();
  return h('div', { class: 'stack-lg' },
    h('div', { class: 'row between' },
      totalsHost,
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn', onclick: () => importDialog(ctx) }, icon('upload'), 'Import CSV'),
        h('button', { type: 'button', class: 'btn', onclick: () => exportTransactions(data) }, icon('download'), 'Export'),
        h('button', { type: 'button', class: 'btn btn-primary', onclick: () => transactionDialog(ctx) }, icon('plus'), 'Add'))),
    card(null, null,
      h('div', { class: 'toolbar' }, search, categoryFilter, typeFilter),
      listHost));
}

function exportTransactions(data) {
  if (!data.transactions.length) {
    toast('There are no transactions to export yet.');
    return;
  }
  const rows = [['Date', 'Type', 'Category', 'Description', 'Amount']];
  for (const t of [...data.transactions].sort((a, b) => a.date.localeCompare(b.date))) {
    rows.push([t.date, t.type, categoryName(data, t.categoryId), t.note, Number((t.amount / 100).toFixed(2))]);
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
    const count = h('strong');
    const importBtn = h('button', { type: 'button', class: 'btn btn-primary' });
    const refresh = () => {
      const n = valid.filter((p) => p.include).length;
      count.textContent = plural(n, 'transaction');
      importBtn.textContent = `Import ${plural(n, 'transaction')}`;
      importBtn.disabled = n === 0;
    };
    const options = categoryOptions(ctx.data);
    const tableRows = valid.map((p) => {
      const tr = h('tr', { class: p.include ? '' : 'excluded' });
      const box = h('input', { type: 'checkbox', checked: p.include, 'aria-label': `Import ${p.note}` });
      box.addEventListener('change', () => {
        p.include = box.checked;
        tr.className = p.include ? '' : 'excluded';
        refresh();
      });
      const categoryCell = p.type === 'income'
        ? h('span', { class: 'badge badge-good' }, 'Income')
        : (() => {
          const el = select(options, p.categoryId, { class: 'select input-sm', 'aria-label': 'Category' });
          el.addEventListener('change', () => { p.categoryId = el.value; });
          return el;
        })();
      // The c-* classes let a phone lay each row out as a card (see .table.review).
      tr.append(
        h('td', { class: 'c-box' }, box),
        h('td', { class: 'c-date nowrap small' }, dateLabel(p.date, { year: true })),
        h('td', { class: 'c-desc' }, h('div', p.note || '—'), p.reason ? h('div', { class: 'tiny muted' }, p.reason) : null),
        h('td', { class: ['c-amt', 'r', p.type === 'income' ? 'pos' : ''] }, p.type === 'income' ? `+${money(p.amount)}` : money(p.amount)),
        h('td', { class: 'c-cat' }, categoryCell));
      return tr;
    });
    refresh();
    importBtn.addEventListener('click', () => {
      const chosen = valid.filter((p) => p.include);
      ctx.update((d) => {
        for (const p of chosen) {
          d.transactions.push({ id: uid(), date: p.date, type: p.type, amount: p.amount, categoryId: p.categoryId, note: p.note });
        }
      });
      dlg.close();
      toast(`Imported ${plural(chosen.length, 'transaction')}.`);
    });
    fill(body,
      h('p', {}, 'Selected: ', count, '. Uncheck anything you don\'t want, and fix categories as needed - future imports learn from your choices.'),
      invalid ? h('div', { class: 'callout warning' }, icon('alert'), h('div', `${plural(invalid, 'row')} couldn't be read and will be skipped. If that's most of the file, go back and check the column choices.`)) : null,
      h('div', { class: 'table-wrap' }, h('table', { class: 'table review' },
        h('thead', {}, h('tr', {}, h('th', h('span', { class: 'sr-only' }, 'Import')), h('th', 'Date'), h('th', 'Description'), h('th', { class: 'r' }, 'Amount'), h('th', 'Category'))),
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

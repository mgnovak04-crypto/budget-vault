// CSV import/export for bank and credit-card statements. Pure functions (no DOM),
// unit-tested in tests/csv.test.js.

import { parseMoney } from './format.js';

/**
 * Turns a downloaded statement into text. Most banks export UTF-8, but some
 * (several Norwegian ones among them) still use Latin-1 / Windows-1252, and
 * Excel's "Unicode text" is UTF-16, so æ, ø and å survive whichever one it is.
 */
export function decodeText(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

export function detectDelimiter(text) {
  const firstLine = text.split(/\r?\n/, 1)[0] || '';
  const counts = { ',': 0, ';': 0, '\t': 0 };
  let inQuotes = false;
  for (const ch of firstLine) {
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && ch in counts) counts[ch] += 1;
  }
  const [best, count] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return count > 0 ? best : ',';
}

/** RFC 4180-style parser: quoted fields, escaped quotes, CRLF/LF line endings. */
export function parseCSV(text, delimiter = detectDelimiter(text)) {
  let src = String(text);
  if (src.charCodeAt(0) === 0xfeff) src = src.slice(1);
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += c;
    } else if (c === '"' && field.trim() === '') {
      field = '';
      inQuotes = true;
    } else if (c === delimiter) {
      row.push(field.trim());
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field.trim());
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (field !== '' || row.length) {
    row.push(field.trim());
    rows.push(row);
  }
  return rows.filter((r) => r.some((f) => f !== ''));
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function ymd(y, m, d) {
  if (!(y >= 1900 && y <= 2200 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
  const date = new Date(y, m - 1, d);
  if (date.getMonth() !== m - 1 || date.getDate() !== d) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Parses a statement date. format: 'MDY' (US) or 'DMY'; ISO dates always work. */
export function parseDate(value, format = 'MDY') {
  const s = String(value || '').trim();
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return ymd(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})\b/);
  if (m) {
    let year = +m[3];
    if (year < 100) year += 2000;
    return format === 'DMY' ? ymd(year, +m[2], +m[1]) : ymd(year, +m[1], +m[2]);
  }
  m = s.match(/^(\d{1,2})[\s-]([A-Za-z]{3})[A-Za-z]*[\s,-]+(\d{4})/);
  if (m && MONTHS.includes(m[2].toLowerCase())) return ymd(+m[3], MONTHS.indexOf(m[2].toLowerCase()) + 1, +m[1]);
  m = s.match(/^([A-Za-z]{3})[A-Za-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/);
  if (m && MONTHS.includes(m[1].toLowerCase())) return ymd(+m[3], MONTHS.indexOf(m[1].toLowerCase()) + 1, +m[2]);
  return null;
}

/** Guesses US (MDY) vs day-first (DMY) from sample values. Dotted dates (13.12.2026) are day-first. */
export function guessDateFormat(values) {
  let dotted = false;
  for (const v of values) {
    const m = String(v).trim().match(/^(\d{1,2})([-/.])(\d{1,2})[-/.]\d{2,4}/);
    if (!m) continue;
    if (+m[1] > 12) return 'DMY';
    if (+m[3] > 12) return 'MDY';
    if (m[2] === '.') dotted = true;
  }
  return dotted ? 'DMY' : 'MDY';
}

/**
 * Picks likely columns from a header row (English or Norwegian bank exports).
 * Returns column indexes, or -1 when not found.
 */
export function guessColumns(header) {
  const names = header.map((h) => String(h).toLowerCase().trim());
  const find = (re, exclude) => names.findIndex((n) => re.test(n) && !(exclude && exclude.test(n)));
  const debit = find(/debit|withdrawal|money out|outflow|paid out|spent|ut fra konto|^ut$|uttak/);
  const credit = find(/credit|deposit|money in|inflow|paid in|inn på konto|^inn$|innskudd/, /card/);
  return {
    date: find(/date|dato|posted|bokført|time/, /rentedato|value date|valuta/),
    description: find(/desc|beskrivelse|tekst|forklaring|payee|merchant|name|memo|details|narrative|transaction|mottaker/, /date|dato|type|id|number|nummer/),
    amount: find(/amount|beløp|belop|value|sum|total/, /debit|credit|withdraw|deposit|balance|saldo/),
    debit,
    credit,
  };
}

export function hasHeaderRow(rows) {
  if (!rows.length) return false;
  return !rows[0].some((cell) => parseDate(cell) || (parseMoney(cell) !== null && /\d/.test(cell)));
}

/** A short merchant key, e.g. "STARBUCKS STORE #1234 SEATTLE" -> "starbucks store seattle". */
export function merchantKey(description) {
  return String(description || '')
    .toLowerCase()
    .replace(/[#*]?\d[\d\-*#/.]*/g, ' ')
    .replace(/[^a-z&' ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .slice(0, 3)
    .join(' ');
}

// Common merchants (US and Norwegian). Order matters: "uber eats" is dining, "uber" is transport.
const KEYWORDS = [
  ['dining', /uber ?eats|doordash|grubhub|postmates|foodora|wolt|starbucks|dunkin|mcdonald|chipotle|subway|wendy|taco bell|burger|pizza|peppes|dolly dimple|espresso house|kaffebrenneriet|7-eleven|narvesen|cafe|kafe|coffee|restaurant|restaurang|bistro|grill|sushi|kitchen|diner|bar & grill/],
  ['groceries', /grocery|groceries|whole foods|trader joe|kroger|safeway|aldi|publix|wegmans|heb\b|h-e-b|food lion|sprouts|costco|sam's club|\brema\b|\bkiwi\b|\bcoop\b|\bmeny\b|bunnpris|\bjoker\b|\bspar\b|oda\.com|market(?!place)/],
  ['transportation', /uber|lyft|shell|chevron|exxon|mobil|bp\b|texaco|citgo|sunoco|valero|circle k|\besso\b|uno-x|\byx\b|\bst1\b|\bvy\b|ruter|skyss|\batb\b|kolumbus|bompenger|autopass|easypark|apcoa|gas station|fuel|parking|parkering|toll|transit|metro|amtrak/],
  ['subscriptions', /netflix|spotify|hulu|disney|hbo|max\.com|viaplay|tv 2 play|tv2 play|youtube|apple\.com\/bill|icloud|prime video|audible|storytel|patreon|substack|paramount|peacock/],
  ['phone', /verizon|at&t|t-mobile|tmobile|comcast|xfinity|spectrum|cox comm|mint mobile|cricket|telenor|telia|ice norge|ice\.no|talkmore|onecall|altibox/],
  ['utilities', /electric|power|energy|water|sewer|utility|pg&e|con ed|duke energy|gas co|fjordkraft|tibber|hafslund|fortum|strøm|nettleie|elvia/],
  ['health', /pharmacy|cvs|walgreens|rite aid|doctor|dental|dentist|medical|clinic|hospital|vision|optometr|apotek|legevakt|tannlege|\blege\b/],
  ['shopping', /amazon|amzn|target|walmart|best buy|ebay|etsy|ikea|home depot|lowe's|macy|nordstrom|old navy|kohl|elkjøp|elkjop|clas ohlson|\bxxl\b|komplett|h&m|europris|\bjula\b|biltema|zalando|finn\.no/],
  ['entertainment', /cinema|kino|theater|theatre|movie|concert|ticketmaster|billettservice|steam|playstation|xbox|nintendo|bowling/],
  ['travel', /airline|airlines|delta|united|southwest|jetblue|american air|norwegian air|\bsas\b|widerøe|wideroe|hotel|marriott|hilton|scandic|thon hotel|airbnb|expedia|booking\.com/],
  ['pets', /petco|petsmart|chewy|vet\b|veterinar|dyrlege|musti|dyrebutikk/],
  ['personal', /salon|barber|frisør|spa\b|gym|fitness|\bsats\b|planet fitness|ulta|sephora|\bkicks\b/],
  ['insurance', /insurance|forsikring|geico|progressive|state farm|allstate|gjensidige|if skadeforsikring|\btryg\b|fremtind/],
  ['fees', /fee|gebyr|interest charge|overdraft|finance charge/],
  ['gifts', /donation|charity|gofundme|church|kirke|innsamling/],
];

/**
 * Suggests a category: first from your own history (same merchant), then from
 * common merchant keywords, else "other".
 */
export function guessCategory(description, history, categoryIds) {
  const key = merchantKey(description);
  if (key && history.has(key) && categoryIds.has(history.get(key))) return history.get(key);
  const text = String(description || '').toLowerCase();
  for (const [id, re] of KEYWORDS) if (categoryIds.has(id) && re.test(text)) return id;
  return 'other';
}

/** Maps merchant keys to the category you most recently used for them. */
export function categoryHistory(transactions) {
  const map = new Map();
  const sorted = [...transactions].filter((t) => t.type === 'expense' && t.note).sort((a, b) => (a.date < b.date ? -1 : 1));
  for (const t of sorted) {
    const key = merchantKey(t.note);
    if (key) map.set(key, t.categoryId);
  }
  return map;
}

/**
 * Turns parsed CSV rows into proposed transactions.
 *   mapping: { date, description, amount, debit, credit, dateFormat, signMode, hasHeader }
 *   signMode: 'negative-is-spending' (bank accounts) or 'positive-is-spending' (credit cards)
 * Rows that look like duplicates, transfers, your fixed bills or debt payments are
 * proposed but unchecked, so nothing gets counted twice by accident.
 */
export function buildImport(rows, mapping, data) {
  const body = mapping.hasHeader ? rows.slice(1) : rows;
  const categoryIds = new Set(data.categories.map((c) => c.id));
  const history = categoryHistory(data.transactions);
  const existing = new Set(data.transactions.map((t) => `${t.date}|${t.amount}|${t.type}|${merchantKey(t.note)}`));
  const billMatchers = data.bills.map((b) => ({ name: merchantKey(b.name), amount: b.amount, label: b.name }));
  const debtMatchers = data.debts.map((d) => ({ name: merchantKey(d.name), label: d.name }));
  const out = [];

  body.forEach((row, index) => {
    const date = parseDate(row[mapping.date], mapping.dateFormat);
    const description = String(row[mapping.description] ?? '').replace(/\s+/g, ' ').trim().slice(0, 140);
    let signed = null; // positive = money in, negative = money out
    if (mapping.amount >= 0) {
      const v = parseMoney(row[mapping.amount]);
      if (v !== null) signed = mapping.signMode === 'positive-is-spending' ? -v : v;
    } else {
      const debit = parseMoney(row[mapping.debit]);
      const credit = parseMoney(row[mapping.credit]);
      if (debit || credit) signed = (credit ? Math.abs(credit) : 0) - (debit ? Math.abs(debit) : 0);
    }
    if (!date || signed === null || signed === 0) {
      out.push({ index, valid: false, raw: row, reason: !date ? "Couldn't read the date" : "Couldn't read the amount" });
      return;
    }
    const type = signed < 0 ? 'expense' : 'income';
    const amount = Math.abs(signed);
    const key = merchantKey(description);
    const lower = description.toLowerCase();
    let include = true;
    let reason = '';
    if (existing.has(`${date}|${amount}|${type}|${key}`)) {
      include = false;
      reason = 'Already in your transactions';
    } else if (/transfer|xfer|zelle to|payment thank you|autopay payment|online payment|credit card payment|card payment|overf[øo]r|överför|egne kontoer/.test(lower)) {
      // "Overføring" / "overført" (Norwegian and Danish) and "överföring" (Swedish) mean transfer.
      include = false;
      reason = 'Looks like a transfer or card payment';
    } else if (type === 'income') {
      include = false;
      reason = data.incomes.length
        ? 'Income: your regular pay is already counted under Bills & income'
        : 'Income: add your regular pay under Bills & income, or tick this to count it as one-off income';
    } else {
      const nameMatch = (name) => name && key && (key.includes(name) || name.includes(key));
      // Exact-amount matches only count for larger bills (rent, insurance), where
      // a coincidence is unlikely.
      const bill = billMatchers.find((b) => nameMatch(b.name) || (b.amount >= 50_00 && b.amount === amount));
      const debt = debtMatchers.find((d) => nameMatch(d.name));
      if (bill) {
        include = false;
        reason = `Matches your fixed bill "${bill.label}" (already counted)`;
      } else if (debt) {
        include = false;
        reason = `Looks like a payment to "${debt.label}" (record it on the Debts page)`;
      }
    }
    out.push({
      index,
      valid: true,
      include,
      reason,
      date,
      type,
      amount,
      note: description,
      categoryId: type === 'income' ? 'income' : guessCategory(description, history, categoryIds),
    });
  });
  return out;
}

// ---------- Export ----------

function csvCell(value) {
  if (typeof value === 'number') return String(value);
  let text = String(value ?? '');
  // Stop spreadsheet apps from treating text as a formula (CSV injection).
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCSV(rows) {
  return rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
}

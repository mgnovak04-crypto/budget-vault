// Money and date formatting. All money in the app is stored as integer cents
// (øre for NOK), so switching currency relabels amounts but never converts them.

export const CURRENCIES = [
  ['NOK', 'Norwegian krone (kr)'],
  ['USD', 'US dollar ($)'],
  ['EUR', 'Euro (€)'],
  ['GBP', 'British pound (£)'],
  ['SEK', 'Swedish krona (kr)'],
  ['DKK', 'Danish krone (kr)'],
  ['CHF', 'Swiss franc (CHF)'],
  ['CAD', 'Canadian dollar ($)'],
  ['AUD', 'Australian dollar ($)'],
];
export const CURRENCY_CODES = CURRENCIES.map(([code]) => code);

/** How numbers are written. "auto" follows the currency (NOK -> 1 234,56 kr). */
export const NUMBER_STYLES = [
  ['auto', 'Match the currency'],
  ['nb-NO', '1 234,56 (Norwegian)'],
  ['en-US', '1,234.56 (English)'],
  ['de-DE', '1.234,56 (European)'],
];
const STYLE_CODES = NUMBER_STYLES.map(([code]) => code);
const LOCALE_FOR_CURRENCY = {
  NOK: 'nb-NO', USD: 'en-US', EUR: 'de-DE', GBP: 'en-GB', SEK: 'sv-SE', DKK: 'da-DK', CHF: 'de-CH', CAD: 'en-CA', AUD: 'en-AU',
};

let currency = 'USD';
let numberLocale = 'en-US';
let dateLocale = 'en-US';
let decimalSep = '.';
let fmt;
let fmtWhole;

function build() {
  fmt = new Intl.NumberFormat(numberLocale, { style: 'currency', currency });
  fmtWhole = new Intl.NumberFormat(numberLocale, { style: 'currency', currency, maximumFractionDigits: 0, minimumFractionDigits: 0 });
  decimalSep = new Intl.NumberFormat(numberLocale).formatToParts(1.5).find((p) => p.type === 'decimal')?.value || '.';
}
build();

export function setMoneyFormat({ currency: c, locale: style } = {}) {
  currency = CURRENCY_CODES.includes(c) ? c : 'USD';
  numberLocale = style && style !== 'auto' && STYLE_CODES.includes(style) ? style : LOCALE_FOR_CURRENCY[currency];
  // The app's words are English; day-first dates everywhere except US style.
  dateLocale = numberLocale === 'en-US' ? 'en-US' : 'en-GB';
  try {
    build();
  } catch {
    numberLocale = 'en-US';
    build();
  }
}

/** Best guess at someone's currency from their browser language, e.g. nb-NO -> NOK. */
export function detectCurrency(languages = globalThis.navigator?.languages || []) {
  for (const lang of languages) {
    if (/^(nb|nn|no)\b|-NO$/i.test(lang)) return 'NOK';
    if (/-GB$/i.test(lang)) return 'GBP';
    if (/-SE$/i.test(lang) || /^sv\b/i.test(lang)) return 'SEK';
    if (/-DK$/i.test(lang) || /^da\b/i.test(lang)) return 'DKK';
    if (/-CH$/i.test(lang)) return 'CHF';
    if (/-CA$/i.test(lang)) return 'CAD';
    if (/-AU$/i.test(lang)) return 'AUD';
    if (/-(AT|BE|CY|DE|EE|ES|FI|FR|GR|HR|IE|IT|LT|LU|LV|MT|NL|PT|SI|SK)$/i.test(lang)) return 'EUR';
    if (/-US$/i.test(lang)) return 'USD';
  }
  return 'USD';
}

export function moneyPlaceholder() {
  return `0${decimalSep}00`;
}

/** Formats integer cents, e.g. money(123456) -> "$1,234.56". */
export function money(cents, { whole = false, sign = false } = {}) {
  const value = (Number(cents) || 0) / 100;
  const text = (whole ? fmtWhole : fmt).format(Math.abs(value));
  if (value < 0) return `−${text}`;
  if (sign && value > 0) return `+${text}`;
  return text;
}

/** Compact money for chart axes: $1.2K, $15K, $1.1M. */
export function moneyCompact(cents) {
  try {
    return new Intl.NumberFormat(numberLocale, {
      style: 'currency', currency, notation: 'compact', maximumFractionDigits: 1,
    }).format((Number(cents) || 0) / 100);
  } catch {
    return money(cents, { whole: true });
  }
}

/**
 * Parses user or bank-CSV input into integer cents. Handles "$1,234.56",
 * "1.234,56", "(45.00)" accounting negatives, and trailing minus signs.
 * Returns null when the text isn't a number.
 */
export function parseMoney(input) {
  if (typeof input === 'number') return Number.isFinite(input) ? Math.round(input * 100) : null;
  let s = String(input ?? '').trim();
  if (!s) return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  s = s.replace(/[\s '’]/g, '').replace(/[^\d.,+\-−]/g, '').replace(/−/g, '-');
  if (s.startsWith('-')) { negative = !negative; s = s.slice(1); } else if (s.startsWith('+')) s = s.slice(1);
  if (s.endsWith('-')) { negative = !negative; s = s.slice(0, -1); }
  if (!s) return null;

  const lastDot = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');
  if (lastDot >= 0 && lastComma >= 0) {
    // Whichever separator comes last is the decimal point.
    s = lastComma > lastDot ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else if (lastComma >= 0) {
    const parts = s.split(',');
    const decimals = parts[parts.length - 1].length;
    s = parts.length === 2 && decimals > 0 && decimals <= 2 ? s.replace(',', '.') : s.replace(/,/g, '');
  } else if ((s.match(/\./g) || []).length > 1) {
    s = s.replace(/\./g, '');
  }
  if (!/^\d*\.?\d*$/.test(s) || s === '.' || s === '') return null;

  const [intPart, fracPart = ''] = s.split('.');
  const frac = `${fracPart}000`;
  let cents = Number(intPart || '0') * 100 + Number(frac.slice(0, 2));
  if (Number(frac[2]) >= 5) cents += 1;
  if (!Number.isSafeInteger(cents) || cents > 1e13) return null;
  return negative ? -cents : cents;
}

/** Cents -> plain editable text, e.g. 123456 -> "1234.56" (or "1234,56" in comma styles). */
export function centsToInput(cents) {
  if (cents === null || cents === undefined || cents === '') return '';
  const n = Number(cents);
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  return `${sign}${Math.floor(abs / 100)}${decimalSep}${String(abs % 100).padStart(2, '0')}`;
}

export function percent(fraction, digits = 0) {
  if (!Number.isFinite(fraction)) return '—';
  return `${(fraction * 100).toFixed(digits)}%`;
}

// ---------- Dates (local time, ISO strings) ----------

export function isoDate(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function today() {
  return isoDate(new Date());
}

function parseIso(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

export function monthLabel(key, { short = false } = {}) {
  const date = parseIso(`${key}-01`);
  return date.toLocaleDateString(dateLocale, { month: short ? 'short' : 'long', year: 'numeric' });
}

export function monthName(key, { short = true } = {}) {
  return parseIso(`${key}-01`).toLocaleDateString(dateLocale, { month: short ? 'short' : 'long' });
}

export function dateLabel(iso, { year = false, weekday = false } = {}) {
  return parseIso(iso).toLocaleDateString(dateLocale, {
    month: 'short',
    day: 'numeric',
    year: year ? 'numeric' : undefined,
    weekday: weekday ? 'short' : undefined,
  });
}

export function plural(n, one, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

export function durationLabel(months) {
  if (!Number.isFinite(months)) return '—';
  const y = Math.floor(months / 12);
  const m = months % 12;
  if (y === 0) return plural(m, 'month');
  if (m === 0) return plural(y, 'year');
  return `${plural(y, 'year')}, ${plural(m, 'month')}`;
}

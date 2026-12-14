import { test, assert } from './harness.js';
import {
  parseCSV, detectDelimiter, parseDate, guessDateFormat, guessColumns, hasHeaderRow, merchantKey, guessCategory,
  toCSV, decodeText,
} from '../app/js/csv.js';
import { buildImport } from '../app/js/bankimport.js';
import { parseMoney, centsToInput, money, moneyPlaceholder, setMoneyFormat, detectCurrency } from '../app/js/format.js';
import { createEmptyData } from '../app/js/store.js';

const plainSpaces = (text) => text.replace(/[  ]/g, ' ');

test('kroner are shown Norwegian-style and can be typed that way', () => {
  setMoneyFormat({ currency: 'NOK', locale: 'auto' });
  try {
    assert.equal(plainSpaces(money(123456)), '1 234,56 kr');
    assert.equal(plainSpaces(money(123456, { whole: true })), '1 235 kr');
    assert.equal(parseMoney(money(123456)), 123456);
    assert.equal(parseMoney(money(-50)), -50);
    assert.equal(parseMoney('kr 1 234,56'), 123456);
    assert.equal(centsToInput(123456), '1234,56');
    assert.equal(parseMoney(centsToInput(123456)), 123456);
    assert.equal(moneyPlaceholder(), '0,00');
    setMoneyFormat({ currency: 'NOK', locale: 'en-US' });
    assert.equal(plainSpaces(money(123456)), 'NOK 1,234.56');
    setMoneyFormat({ currency: 'EUR', locale: 'nb-NO' });
    assert.equal(plainSpaces(money(123456)), '1 234,56 €');
    setMoneyFormat({ currency: 'GBP', locale: 'auto' });
    assert.equal(money(123456), '£1,234.56');
  } finally {
    setMoneyFormat({ currency: 'USD', locale: 'auto' });
  }
  assert.equal(money(123456), '$1,234.56');
});

test('currency is guessed from the browser language', () => {
  assert.equal(detectCurrency(['nb-NO', 'en']), 'NOK');
  assert.equal(detectCurrency(['no']), 'NOK');
  assert.equal(detectCurrency(['en-NO']), 'NOK');
  assert.equal(detectCurrency(['en-GB']), 'GBP');
  assert.equal(detectCurrency(['de-DE']), 'EUR');
  assert.equal(detectCurrency(['en-US']), 'USD');
  assert.equal(detectCurrency([]), 'USD');
});

test('Norwegian bank exports: columns, dotted dates, amounts and merchants', () => {
  const text = [
    'Dato;Beskrivelse;Rentedato;Ut fra konto;Inn på konto',
    '01.12.2026;REMA 1000 GRÜNERLØKKA;01.12.2026;345,50;',
    '03.12.2026;Lønn;03.12.2026;;32 500,00',
    '05.12.2026;VY APP;05.12.2026;1 249,00;',
    '06.12.2026;NAVY FEDERAL;06.12.2026;10,00;',
    '07.12.2026;Overføring til sparekonto;07.12.2026;2 000,00;',
  ].join('\n');
  assert.equal(detectDelimiter(text), ';');
  const rows = parseCSV(text);
  assert.ok(hasHeaderRow(rows));
  const cols = guessColumns(rows[0]);
  assert.deepEqual(cols, { date: 0, description: 1, amount: -1, debit: 3, credit: 4 });
  assert.equal(guessDateFormat(rows.slice(1).map((r) => r[0])), 'DMY');
  const proposal = buildImport(rows, { hasHeader: true, ...cols, dateFormat: 'DMY', signMode: 'negative-is-spending' }, createEmptyData());
  assert.equal(proposal[0].date, '2026-12-01');
  assert.equal(proposal[0].type, 'expense');
  assert.equal(proposal[0].amount, 345_50);
  assert.equal(proposal[0].categoryId, 'groceries');
  assert.equal(proposal[1].type, 'income');
  assert.equal(proposal[1].amount, 32_500_00);
  assert.equal(proposal[1].include, false);
  assert.ok(/add your regular pay/.test(proposal[1].reason), 'no regular income set up yet, so say how to count it');
  assert.equal(proposal[2].categoryId, 'transportation');
  assert.equal(proposal[2].amount, 1_249_00);
  assert.equal(proposal[3].categoryId, 'other', '"NAVY" must not match the "Vy" railway keyword');
  assert.equal(proposal[4].include, false, 'a transfer to savings is not spending');
  assert.equal(proposal[4].reason, 'Looks like a transfer or card payment');

  const withSalary = createEmptyData();
  withSalary.incomes.push({ id: 'pay', name: 'Salary', amount: 32_500_00, frequency: 'monthly' });
  const again = buildImport(rows, { hasHeader: true, ...cols, dateFormat: 'DMY', signMode: 'negative-is-spending' }, withSalary);
  assert.equal(again[1].include, false);
  assert.ok(/already counted under Bills & income/.test(again[1].reason));
});

test('statements saved as Latin-1, UTF-8 or UTF-16 keep æ, ø and å', () => {
  const text = 'Dato;Beløp;Tekst\n01.12.2026;-345,50;REMA 1000 GRÜNERLØKKA\n02.12.2026;-89,00;Kaffe på hjørnet\n';
  const latin1 = Uint8Array.from(text, (ch) => ch.charCodeAt(0));
  const utf8 = new TextEncoder().encode(text);
  const utf8Bom = new Uint8Array([0xef, 0xbb, 0xbf, ...utf8]);
  const utf16 = new Uint8Array([0xff, 0xfe, ...Array.from(text).flatMap((ch) => [ch.charCodeAt(0) & 0xff, ch.charCodeAt(0) >> 8])]);
  for (const [name, bytes] of Object.entries({ latin1, utf8, utf8Bom, utf16 })) {
    assert.equal(decodeText(bytes), text, name);
    assert.equal(decodeText(bytes.buffer), text, `${name} (ArrayBuffer)`);
  }
  const rows = parseCSV(decodeText(latin1));
  assert.deepEqual(guessColumns(rows[0]), { date: 0, description: 2, amount: 1, debit: -1, credit: -1 });
  assert.equal(rows[1][2], 'REMA 1000 GRÜNERLØKKA');
});

test('parses quoted fields, escaped quotes, CRLF and a byte-order mark', () => {
  const text = '﻿Date,Description,Amount\r\n2026-12-01,"Coffee, large",-4.50\r\n2026-12-02,"Say ""hi""",10\r\n\r\n';
  assert.deepEqual(parseCSV(text), [
    ['Date', 'Description', 'Amount'],
    ['2026-12-01', 'Coffee, large', '-4.50'],
    ['2026-12-02', 'Say "hi"', '10'],
  ]);
});

test('detects semicolon and tab delimiters', () => {
  assert.equal(detectDelimiter('Datum;Beschreibung;Betrag\n01.12.2026;Bäcker;-3,20'), ';');
  assert.equal(detectDelimiter('a\tb\tc\n1\t2\t3'), '\t');
  assert.deepEqual(parseCSV('a;b\n"x;y";2'), [['a', 'b'], ['x;y', '2']]);
});

test('parses common statement date formats', () => {
  assert.equal(parseDate('12/13/2026', 'MDY'), '2026-12-13');
  assert.equal(parseDate('13/12/2026', 'DMY'), '2026-12-13');
  assert.equal(parseDate('2026-12-13'), '2026-12-13');
  assert.equal(parseDate('12/13/26', 'MDY'), '2026-12-13');
  assert.equal(parseDate('Dec 13, 2026'), '2026-12-13');
  assert.equal(parseDate('13 Dec 2026'), '2026-12-13');
  assert.equal(parseDate('01.12.2026', 'DMY'), '2026-12-01');
  assert.equal(parseDate('02/30/2026', 'MDY'), null);
  assert.equal(parseDate('nonsense'), null);
  assert.equal(guessDateFormat(['01/02/2026', '13/02/2026']), 'DMY');
  assert.equal(guessDateFormat(['01/02/2026', '02/28/2026']), 'MDY');
});

test('parses money in many formats into cents', () => {
  assert.equal(parseMoney('$1,234.56'), 123456);
  assert.equal(parseMoney('(45.00)'), -4500);
  assert.equal(parseMoney('1.234,56'), 123456);
  assert.equal(parseMoney('-12.5'), -1250);
  assert.equal(parseMoney('12,50'), 1250);
  assert.equal(parseMoney('1,234'), 123400);
  assert.equal(parseMoney('45.00-'), -4500);
  assert.equal(parseMoney('−7.25'), -725);
  assert.equal(parseMoney('0.015'), 2);
  assert.equal(parseMoney('19.99'), 1999);
  assert.equal(parseMoney(''), null);
  assert.equal(parseMoney('abc'), null);
  assert.equal(centsToInput(123456), '1234.56');
  assert.equal(centsToInput(-5), '-0.05');
});

test('guesses columns from headers, including separate debit/credit columns', () => {
  assert.deepEqual(guessColumns(['Transaction Date', 'Description', 'Amount']), { date: 0, description: 1, amount: 2, debit: -1, credit: -1 });
  const split = guessColumns(['Posting Date', 'Payee', 'Debit Amount', 'Credit Amount', 'Balance']);
  assert.equal(split.amount, -1);
  assert.equal(split.debit, 2);
  assert.equal(split.credit, 3);
  assert.ok(hasHeaderRow([['Date', 'Description', 'Amount'], ['2026-12-01', 'x', '1']]));
  assert.ok(!hasHeaderRow([['2026-12-01', 'x', '1']]));
});

test('merchant keys ignore store numbers and dates', () => {
  assert.equal(merchantKey('STARBUCKS STORE #1234 SEATTLE WA'), 'starbucks store seattle');
  assert.equal(merchantKey('STARBUCKS STORE #9876 SEATTLE WA 12/01'), 'starbucks store seattle');
});

test('categories come from your history first, then merchant keywords', () => {
  const ids = new Set(createEmptyData().categories.map((c) => c.id));
  assert.equal(guessCategory('WHOLE FOODS MARKET #10', new Map(), ids), 'groceries');
  assert.equal(guessCategory('UBER EATS 8005928996', new Map(), ids), 'dining');
  assert.equal(guessCategory('UBER TRIP HELP.UBER.COM', new Map(), ids), 'transportation');
  assert.equal(guessCategory('NETFLIX.COM', new Map(), ids), 'subscriptions');
  assert.equal(guessCategory('MYSTERY VENDOR', new Map(), ids), 'other');
  const history = new Map([['whole foods market', 'shopping']]);
  assert.equal(guessCategory('WHOLE FOODS MARKET #10', history, ids), 'shopping');
});

test('import proposals skip duplicates, transfers, income and fixed bills by default', () => {
  const data = createEmptyData();
  data.bills.push({ id: 'rent', name: 'Rent', amount: 1500_00, frequency: 'monthly', dueDay: 1, dueMonth: 1, categoryId: 'housing', autopay: false, paid: {} });
  data.transactions.push({ id: 't1', date: '2026-12-03', type: 'expense', amount: 23_45, categoryId: 'dining', note: 'CHIPOTLE 123' });
  const rows = parseCSV([
    'Date,Description,Amount',
    '12/01/2026,PAYROLL ACME INC,2500.00',
    '12/01/2026,ZELLE TO LANDLORD,-1500.00',
    '12/02/2026,WHOLE FOODS MARKET,-87.20',
    '12/03/2026,CHIPOTLE 123,-23.45',
    '12/04/2026,ONLINE TRANSFER TO SAVINGS,-200.00',
    '12/05/2026,REFUND AMAZON,15.00',
    'bad date,Something,-1.00',
  ].join('\n'));
  const proposal = buildImport(rows, { hasHeader: true, date: 0, description: 1, amount: 2, debit: -1, credit: -1, dateFormat: 'MDY', signMode: 'negative-is-spending' }, data);
  const by = (text) => proposal.find((p) => p.note && p.note.includes(text));
  assert.equal(by('PAYROLL').type, 'income');
  assert.equal(by('PAYROLL').include, false);
  assert.equal(by('LANDLORD').action, 'bill', 'matches the rent bill amount, so it marks the bill paid');
  assert.equal(by('LANDLORD').include, true);
  assert.equal(by('WHOLE FOODS').include, true);
  assert.equal(by('WHOLE FOODS').amount, 87_20);
  assert.equal(by('WHOLE FOODS').categoryId, 'groceries');
  assert.equal(by('CHIPOTLE').include, false, 'duplicate of an existing transaction');
  assert.equal(by('TRANSFER').include, false);
  assert.equal(proposal.filter((p) => !p.valid).length, 1);
});

test('credit-card style files treat positive amounts as spending', () => {
  const rows = [['2026-12-02', 'TARGET 0001', '54.10'], ['2026-12-05', 'PAYMENT THANK YOU', '-300.00']];
  const proposal = buildImport(rows, { hasHeader: false, date: 0, description: 1, amount: 2, debit: -1, credit: -1, dateFormat: 'MDY', signMode: 'positive-is-spending' }, createEmptyData());
  assert.equal(proposal[0].type, 'expense');
  assert.equal(proposal[0].amount, 54_10);
  assert.equal(proposal[0].categoryId, 'shopping');
  assert.equal(proposal[1].include, false);
});

test('separate money-in / money-out columns are combined', () => {
  const rows = [['2026-12-02', 'GROCERY OUTLET', '40.00', ''], ['2026-12-03', 'INTEREST PAID', '', '1.25']];
  const proposal = buildImport(rows, { hasHeader: false, date: 0, description: 1, amount: -1, debit: 2, credit: 3, dateFormat: 'MDY', signMode: 'negative-is-spending' }, createEmptyData());
  assert.equal(proposal[0].type, 'expense');
  assert.equal(proposal[0].amount, 40_00);
  assert.equal(proposal[1].type, 'income');
  assert.equal(proposal[1].amount, 1_25);
});

test('CSV export escapes text and blocks spreadsheet formulas', () => {
  const csv = toCSV([['Date', 'Note', 'Amount'], ['2026-12-01', '=HYPERLINK("http://evil")', -12.5], ['2026-12-02', 'Comma, "quote"', 3]]);
  const lines = csv.split('\r\n');
  assert.equal(lines[1], `2026-12-01,"'=HYPERLINK(""http://evil"")",-12.5`);
  assert.equal(lines[2], '2026-12-02,"Comma, ""quote""",3');
  assert.equal(toCSV([['+1 (555) 0100', '@SUM(1)']]), "'+1 (555) 0100,'@SUM(1)");
});

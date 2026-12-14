import { test, assert } from './harness.js';
import { calendarEntries, calendarFile, icsText, foldLine } from '../app/js/calendar.js';
import { createEmptyData, normalizeData } from '../app/js/store.js';

function budget() {
  const data = createEmptyData();
  data.incomes.push({ id: 'pay', name: 'Salary', amount: 32000_00, frequency: 'monthly', payDay: 15 });
  data.bills.push(
    { id: 'rent', name: 'Rent', amount: 12000_00, frequency: 'monthly', dueDay: 1, categoryId: 'housing' },
    { id: 'gym', name: 'Gym', amount: 300_00, frequency: 'semimonthly', dueDay: 15 },
    { id: 'ins', name: 'Car insurance, yearly', amount: 6000_00, frequency: 'yearly', dueDay: 31, dueMonth: 3 },
    { id: 'net', name: 'Netflix', amount: 129_00, frequency: 'monthly', dueDay: 5, autopay: true },
    { id: 'lunch', name: 'Lunch club', amount: 100_00, frequency: 'weekly' },
  );
  data.debts.push(
    { id: 'visa', name: 'Visa', kind: 'credit_card', balance: 20000_00, apr: 20, minPayment: 1500_00, dueDay: 10 },
    { id: 'gone', name: 'Old loan', balance: 0, minPayment: 500_00, dueDay: 10 },
  );
  return normalizeData(data);
}

test('bills, debts and paydays become repeating calendar entries', () => {
  const entries = calendarEntries(budget(), '2026-12-14', { money: (c) => `${c / 100} kr` });
  const by = Object.fromEntries(entries.map((e) => [e.uid, e]));
  assert.deepEqual(Object.keys(by), ['bill-rent', 'bill-gym-1', 'bill-gym-2', 'bill-ins', 'bill-net', 'debt-visa', 'pay-pay']);
  assert.deepEqual(by['bill-rent'], { summary: 'Rent due · 12000 kr', alarm: true, uid: 'bill-rent', start: '2026-12-01', rule: 'FREQ=MONTHLY;BYMONTHDAY=1' });
  assert.equal(by['bill-gym-2'].rule, 'FREQ=MONTHLY;BYMONTHDAY=28,29,30;BYSETPOS=-1', 'the 30th, or the end of February');
  assert.equal(by['bill-ins'].start, '2027-03-31');
  assert.equal(by['bill-ins'].rule, 'FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=28,29,30,31;BYSETPOS=-1');
  assert.equal(by['bill-net'].alarm, false, 'autopay needs no reminder');
  assert.equal(by['debt-visa'].summary, 'Visa payment due · 1500 kr');
  // Payday on the 15th, or the Friday before a weekend: this month's is Tue 15 Dec.
  assert.equal(by['pay-pay'].start, '2026-12-15');
  assert.equal(by['pay-pay'].rule, 'FREQ=MONTHLY;BYMONTHDAY=13,14,15;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1');
});

test('the calendar file is valid iCalendar text', () => {
  const file = calendarFile(calendarEntries(budget(), '2026-12-14'), '20261214T120000Z');
  assert.ok(file.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n'));
  assert.ok(file.endsWith('END:VCALENDAR\r\n'));
  assert.equal(file.match(/BEGIN:VEVENT/g).length, 7);
  assert.equal(file.match(/BEGIN:VALARM/g).length, 5, 'bills without autopay and debts remind you');
  assert.ok(file.includes('SUMMARY:Car insurance\\, yearly due'));
  assert.ok(file.includes('DTSTART;VALUE=DATE:20261201\r\nDTEND;VALUE=DATE:20261202'));
  for (const line of file.split('\r\n')) assert.ok(new TextEncoder().encode(line).length <= 75, line);
  assert.equal(icsText('a;b,c\\d\ne'), 'a\\;b\\,c\\\\d\\ne');
  const long = `SUMMARY:${'Strøm '.repeat(20)}`;
  const folded = foldLine(long);
  assert.equal(folded.replace(/\r\n /g, ''), long);
  assert.ok(folded.split('\r\n').every((l) => new TextEncoder().encode(l).length <= 75));
});

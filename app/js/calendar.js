// Bills, debt payments and paydays as a calendar file (.ics, RFC 5545) to add to the
// phone's or computer's calendar: each repeats on its own schedule, and bills and debt
// payments remind you the day before. Nothing leaves the device unless you open the
// file; it is not encrypted, so it says so where it is downloaded.
// Pure functions (no DOM); tested in tests/calendar.test.js.

import { twiceMonthlyDays, hasPaySchedule, monthOf, addMonths, daysInMonth, payDates, addDays } from './finance.js';

const pad = (n) => String(n).padStart(2, '0');
const compact = (iso) => iso.replace(/-/g, '');

/** Escapes text for an iCalendar value (RFC 5545, 3.3.11). */
export function icsText(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

/** Folds a content line to at most 75 bytes per line (RFC 5545, 3.1). */
export function foldLine(line) {
  const bytes = new TextEncoder().encode(line);
  if (bytes.length <= 75) return line;
  const parts = [];
  let current = '';
  let size = 0;
  for (const ch of line) {
    const n = new TextEncoder().encode(ch).length;
    if (size + n > (parts.length ? 74 : 75)) {
      parts.push(current);
      current = '';
      size = 0;
    }
    current += ch;
    size += n;
  }
  parts.push(current);
  return parts.join('\r\n ');
}

/**
 * BYMONTHDAY for "the given day, or the month's last day when it's shorter": day 30
 * is the 28th or 29th in February and the 30th in a 31-day month.
 */
function monthDayRule(day) {
  if (day <= 28) return `BYMONTHDAY=${day}`;
  const days = [];
  for (let d = 28; d <= day; d++) days.push(d);
  return `BYMONTHDAY=${days.join(',')};BYSETPOS=-1`;
}

/** Like monthDayRule, moved to the Friday before when it falls on a weekend. */
function workdayRule(day) {
  if (day <= 2) return monthDayRule(day); // would move into the month before: keep the day
  const from = day <= 28 ? day - 2 : 26;
  const days = [];
  for (let d = from; d <= day; d++) days.push(d);
  return `BYMONTHDAY=${days.join(',')};BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1`;
}

/** The first date in or after `fromKey`'s month on the given day (clamped to the month's end). */
function firstOnDay(fromKey, day, monthOk = () => true) {
  for (let i = 0; i < 24; i++) {
    const key = addMonths(fromKey, i);
    if (monthOk(Number(key.slice(5, 7)))) return `${key}-${pad(Math.min(day, daysInMonth(key)))}`;
  }
  return `${fromKey}-01`;
}

/**
 * One calendar entry per bill, debt and income with a schedule:
 *   { uid, summary, start: 'YYYY-MM-DD', rule: 'FREQ=...', alarm: boolean }
 */
export function calendarEntries(data, todayIso, { money = (cents) => String(cents / 100) } = {}) {
  const key = monthOf(todayIso);
  const out = [];
  for (const bill of data.bills) {
    const summary = `${bill.name} due · ${money(bill.amount)}`;
    const base = { summary, alarm: !bill.autopay };
    if (bill.frequency === 'monthly') {
      out.push({ ...base, uid: `bill-${bill.id}`, start: firstOnDay(key, bill.dueDay), rule: `FREQ=MONTHLY;${monthDayRule(bill.dueDay)}` });
    } else if (bill.frequency === 'semimonthly') {
      twiceMonthlyDays(bill.dueDay).forEach((day, i) => {
        out.push({ ...base, uid: `bill-${bill.id}-${i + 1}`, start: firstOnDay(key, day), rule: `FREQ=MONTHLY;${monthDayRule(day)}` });
      });
    } else if (bill.frequency === 'quarterly') {
      const inCycle = (m) => (((m - bill.dueMonth) % 3) + 3) % 3 === 0;
      out.push({ ...base, uid: `bill-${bill.id}`, start: firstOnDay(key, bill.dueDay, inCycle), rule: `FREQ=MONTHLY;INTERVAL=3;${monthDayRule(bill.dueDay)}` });
    } else if (bill.frequency === 'yearly') {
      out.push({ ...base, uid: `bill-${bill.id}`, start: firstOnDay(key, bill.dueDay, (m) => m === bill.dueMonth), rule: `FREQ=YEARLY;BYMONTH=${bill.dueMonth};${monthDayRule(bill.dueDay)}` });
    }
    // Weekly and every-2-weeks bills have no set day of the month to show.
  }
  for (const debt of data.debts) {
    if (debt.balance <= 0 || debt.minPayment <= 0) continue;
    out.push({
      uid: `debt-${debt.id}`,
      summary: `${debt.name} payment due · ${money(debt.minPayment)}`,
      start: firstOnDay(key, debt.dueDay),
      rule: `FREQ=MONTHLY;${monthDayRule(debt.dueDay)}`,
      alarm: true,
    });
  }
  for (const income of data.incomes) {
    if (!hasPaySchedule(income) || income.amount <= 0) continue;
    const summary = `Payday: ${income.name} · ${money(income.amount)}`;
    const dayRule = (day) => (income.payEarly ? workdayRule(day) : monthDayRule(day));
    const [next] = payDates(income, `${key}-01`, addDays(todayIso, 400));
    if (!next) continue;
    if (income.frequency === 'monthly') {
      out.push({ uid: `pay-${income.id}`, summary, start: next, rule: `FREQ=MONTHLY;${dayRule(income.payDay)}`, alarm: false });
    } else if (income.frequency === 'semimonthly') {
      twiceMonthlyDays(income.payDay).forEach((day, i) => {
        const [first] = payDates({ ...income, frequency: 'monthly', payDay: day }, `${key}-01`, addDays(todayIso, 400));
        out.push({ uid: `pay-${income.id}-${i + 1}`, summary, start: first, rule: `FREQ=MONTHLY;${dayRule(day)}`, alarm: false });
      });
    } else if (income.frequency === 'weekly' || income.frequency === 'biweekly') {
      out.push({ uid: `pay-${income.id}`, summary, start: next, rule: `FREQ=WEEKLY;INTERVAL=${income.frequency === 'weekly' ? 1 : 2}`, alarm: false });
    } else {
      const day = Number(income.payDate.slice(8, 10));
      const month = Number(income.payDate.slice(5, 7));
      const rule = income.frequency === 'yearly'
        ? `FREQ=YEARLY;BYMONTH=${month};${dayRule(day)}`
        : `FREQ=MONTHLY;INTERVAL=3;${dayRule(day)}`;
      out.push({ uid: `pay-${income.id}`, summary, start: next, rule, alarm: false });
    }
  }
  return out;
}

/** The calendar file's text. `stamp` is the time it was made (UTC), e.g. '20261214T120000Z'. */
export function calendarFile(entries, stamp) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Budget Vault//Bills and paydays//EN', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:Budget Vault'];
  for (const e of entries) {
    lines.push(
      'BEGIN:VEVENT',
      `UID:${e.uid}@budget-vault`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${compact(e.start)}`,
      `DTEND;VALUE=DATE:${compact(addDays(e.start, 1))}`,
      `RRULE:${e.rule}`,
      `SUMMARY:${icsText(e.summary)}`,
      'TRANSP:TRANSPARENT',
    );
    if (e.alarm) {
      lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsText(`Tomorrow: ${e.summary}`)}`, 'TRIGGER:-PT12H', 'END:VALARM');
    }
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return `${lines.map(foldLine).join('\r\n')}\r\n`;
}

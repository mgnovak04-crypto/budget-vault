import { test, assert } from './harness.js';
import { reminderSchedule, reminderRows, sealReminder, openReminder, newDeviceKey } from '../app/js/reminders.js';
import { createEmptyData, normalizeData } from '../app/js/store.js';
import { setMoneyFormat } from '../app/js/format.js';

function budget() {
  const data = createEmptyData();
  data.settings.currency = 'NOK';
  data.incomes.push({ id: 'pay', name: 'Salary', amount: 32000_00, frequency: 'monthly', payDay: 15, payEarly: true });
  data.bills.push(
    { id: 'rent', name: 'Rent', amount: 12000_00, frequency: 'monthly', dueDay: 1, categoryId: 'housing', paid: {} },
    { id: 'power', name: 'Fjordkraft', amount: 1500_00, frequency: 'monthly', dueDay: 20, categoryId: 'utilities', paid: { '2026-12': true } },
  );
  data.debts.push({ id: 'visa', name: 'Visa card', kind: 'credit_card', balance: 20000_00, apr: 22.9, minPayment: 1500_00, dueDay: 10, payments: [] });
  return normalizeData(data);
}

test('reminders: the evening before each unpaid bill, and payday mornings', () => {
  setMoneyFormat({ currency: 'NOK', locale: 'auto' });
  const now = new Date(2026, 11, 14, 12, 0); // Mon 14 Dec 2026, noon local time
  const list = reminderSchedule(budget(), now);
  const titles = list.map((r) => `${r.at.getMonth() + 1}/${r.at.getDate()} ${r.at.getHours()}h ${r.title}`);
  assert.ok(titles.includes('12/15 8h Payday: Salary'), titles.join(' | '));
  assert.ok(titles.includes('12/31 18h Rent due tomorrow'), 'January rent, the evening before');
  assert.ok(!titles.some((t) => /Fjordkraft/.test(t) && t.startsWith('12/19')), 'December power is already paid');
  assert.ok(!titles.some((t) => /Fjordkraft/.test(t)), 'December power is paid, and January\'s is past the 5-week window');
  assert.ok(titles.includes('1/9 18h Visa card payment due tomorrow'));
  assert.ok(list.every((r) => r.at > now), 'only future times');
  for (let i = 1; i < list.length; i += 1) assert.ok(list[i - 1].at <= list[i].at, 'in time order');
  const rent = list.find((r) => r.title === 'Rent due tomorrow');
  assert.ok(/12 000,00 kr · Tap to mark it paid\./.test(rent.body.replace(/\s/g, ' ')), rent.body);
});

test('reminders: a bill paid ahead gets no reminder', () => {
  const data = budget();
  data.bills[0].paid['2027-01'] = true;
  const list = reminderSchedule(data, new Date(2026, 11, 14, 12, 0));
  assert.ok(!list.some((r) => r.title === 'Rent due tomorrow'));
});

test('reminders: sealed for one device, opened only with its key', async () => {
  const key = newDeviceKey();
  const sealed = await sealReminder(key, { t: 'Rent due tomorrow', b: '12 000 kr' });
  assert.ok(/^[A-Za-z0-9_-]+$/.test(sealed));
  assert.ok(!sealed.includes('Rent'));
  assert.deepEqual(await openReminder(key, sealed), { t: 'Rent due tomorrow', b: '12 000 kr' });
  let failed = false;
  try { await openReminder(newDeviceKey(), sealed); } catch { failed = true; }
  assert.ok(failed, 'another key cannot open it');
});

test('reminders: rows for every device, with a fingerprint that follows the schedule', async () => {
  const devices = [{ id: '11111111-1111-4111-8111-111111111111', key: newDeviceKey() }, { id: '22222222-2222-4222-8222-222222222222', key: newDeviceKey() }];
  const now = new Date(2026, 11, 14, 12, 0);
  const data = budget();
  const a = await reminderRows(data, devices, now);
  const perDevice = reminderSchedule(data, now).length;
  assert.equal(a.rows.length, perDevice * 2);
  assert.ok(a.rows.every((r) => /^[A-Za-z0-9_-]{20,2000}$/.test(r.payload)), 'fits the server check');
  const b = await reminderRows(data, devices, now);
  assert.equal(a.fingerprint, b.fingerprint, 'same schedule, same fingerprint (payloads differ, IVs are random)');
  data.bills[0].paid['2027-01'] = true;
  assert.ok((await reminderRows(data, devices, now)).fingerprint !== a.fingerprint);
});

test('reminder devices in the vault are validated', () => {
  const data = normalizeData({
    reminderDevices: [
      { id: '11111111-1111-4111-8111-111111111111', key: 'A'.repeat(43), name: 'iPhone', added: '2026-12-14' },
      { id: '11111111-1111-4111-8111-111111111111', key: 'B'.repeat(43), name: 'dup' },
      { id: 'nope', key: 'A'.repeat(43) },
      { id: '33333333-3333-4333-8333-333333333333', key: 'short' },
    ],
  });
  assert.deepEqual(data.reminderDevices, [{ id: '11111111-1111-4111-8111-111111111111', key: 'A'.repeat(43), name: 'iPhone', added: '2026-12-14' }]);
});

test('SQL regexes stay within PostgreSQL limits (at most 255 repeats)', async () => {
  const { readdir, readFile } = await import('node:fs/promises');
  const dir = new URL('../supabase/', import.meta.url);
  for (const name of (await readdir(dir)).filter((n) => n.endsWith('.sql'))) {
    const sql = await readFile(new URL(name, dir), 'utf8');
    for (const [, lo, hi] of sql.matchAll(/\{(\d+)(?:,(\d+))?\}/g)) {
      assert.ok(Number(hi ?? lo) <= 255, `${name}: regex repeat {${lo},${hi}} is over PostgreSQL's limit of 255`);
    }
  }
});

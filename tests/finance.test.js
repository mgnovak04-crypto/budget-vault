import { test, assert } from './harness.js';
import {
  spendingBreakdown, incomeBreakdown, toMonthly, addMonths, monthDiff, daysInMonth, addDays, monthsEnding, categoryAverages, monthSummary,
  simulatePayoff, comparePayoff, extraScenarios, billDueOn, upcomingPayments, forecastYear, billAmountInMonth,
  planVsActual, needsWantsSavings, yearReview, debtStats, savingsFor, goalProgress, insights, easterSunday,
  eventsInMonth, upcomingEvents, monthlySetAside, seasonalSpikes, detectRecurringCharges, netWorth, healthCheck,
  payDates, payPeriod, paydaysFor, paydayDueFor, payExpectedSoon, recordPayArrival, arrivalsAfterScheduleChange, weekday, daysBetween, billPayment, billCostInMonth, moneyActivity, activityTotals,
  scheduledPayments, frequentMerchants, frequentCategories, toPaySoon, billMonthToPay, budgetRows, carriedInto, forecastNextMonth,
} from '../app/js/finance.js';
import { createEmptyData } from '../app/js/store.js';
import { pieSlices } from '../app/js/charts.js';

const tx = (date, amount, categoryId = 'groceries', type = 'expense') => ({ id: `${date}-${amount}-${categoryId}`, date, amount, categoryId, type, note: '' });
const debt = (id, balance, apr, minPayment, extra = {}) => ({ id, name: id, kind: 'credit_card', balance, startBalance: balance, apr, minPayment, dueDay: 15, payments: [], ...extra });

test('toMonthly converts frequencies to monthly amounts', () => {
  assert.equal(toMonthly(1000_00, 'monthly'), 1000_00);
  assert.equal(toMonthly(1000_00, 'biweekly'), 2166_67);
  assert.equal(toMonthly(100_00, 'weekly'), 433_33);
  assert.equal(toMonthly(1200_00, 'yearly'), 100_00);
  assert.equal(toMonthly(300_00, 'quarterly'), 100_00);
  assert.equal(toMonthly(500_00, 'semimonthly'), 1000_00);
});

test('month arithmetic crosses year boundaries', () => {
  assert.equal(addMonths('2026-12', 1), '2027-01');
  assert.equal(addMonths('2027-01', -1), '2026-12');
  assert.equal(addMonths('2027-01', -13), '2025-12');
  assert.equal(monthDiff('2026-11', '2027-02'), 3);
  assert.equal(daysInMonth('2028-02'), 29);
  assert.equal(daysInMonth('2027-02'), 28);
  assert.deepEqual(monthsEnding('2027-01', 3), ['2026-11', '2026-12', '2027-01']);
});

test('addDays handles month ends and daylight-saving changes', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2026-03-07', 1), '2026-03-08');
  assert.equal(addDays('2026-11-01', 1), '2026-11-02');
  assert.equal(addDays('2028-02-28', 1), '2028-02-29');
});

test('category averages only count months since your first transaction', () => {
  const transactions = [
    tx('2026-10-05', 300_00), tx('2026-10-20', 100_00, 'dining'),
    tx('2026-11-02', 500_00), tx('2026-11-15', 300_00, 'dining'),
    tx('2026-12-01', 999_00), // outside the window (current month)
    tx('2026-11-03', 50_00, 'income', 'income'),
  ];
  const avg = categoryAverages(transactions, { endMonth: '2026-11', months: 3 });
  assert.equal(avg.months, 2);
  assert.equal(avg.fromMonth, '2026-10');
  assert.equal(avg.byCategory.groceries, 400_00);
  assert.equal(avg.byCategory.dining, 200_00);
  assert.equal(avg.total, 600_00);
  const last = categoryAverages(transactions, { endMonth: '2026-11', months: 1 });
  assert.equal(last.months, 1);
  assert.equal(last.byCategory.groceries, 500_00);
  assert.equal(categoryAverages([], { endMonth: '2026-11', months: 3 }).months, 0);
});

test('month summary computes leftover, safe-to-spend and pace', () => {
  const data = createEmptyData();
  data.incomes.push({ id: 'pay', name: 'Pay', amount: 3000_00, frequency: 'monthly' });
  data.bills.push({ id: 'rent', name: 'Rent', amount: 1000_00, frequency: 'monthly', dueDay: 1, dueMonth: 1, categoryId: 'housing', autopay: false, paid: {} });
  data.debts.push(debt('card', 2000_00, 20, 200_00));
  data.goals.push({ id: 'g', name: 'Trip', kind: 'savings', target: 1000_00, targetDate: '', monthly: 100_00, contributions: [] });
  data.transactions.push(tx('2026-12-03', 300_00), tx('2026-12-09', 200_00, 'dining'));
  const s = monthSummary(data, '2026-12', '2026-12-10');
  assert.equal(s.income, 3000_00);
  assert.equal(s.bills, 1000_00);
  assert.equal(s.debt, 200_00);
  assert.equal(s.savings, 100_00);
  assert.equal(s.spending, 500_00);
  assert.equal(s.leftover, 1200_00);
  assert.equal(s.daysLeft, 22);
  assert.equal(s.safePerDay, Math.floor(1200_00 / 22));
  assert.ok(s.hasProjection);
  assert.equal(s.projectedSpending, 1550_00);
  assert.equal(s.projectedLeftover, 150_00);
});

test('extra debt payments and savings contributions count toward the month', () => {
  const data = createEmptyData();
  data.debts.push(debt('card', 1000_00, 20, 100_00, { payments: [{ id: 'p', date: '2026-12-05', amount: 400_00, note: '' }] }));
  data.goals.push({ id: 'g', name: 'Fund', kind: 'emergency', target: 500_00, targetDate: '', monthly: 100_00, contributions: [{ id: 'c', date: '2026-12-02', amount: 450_00 }] });
  assert.equal(monthSummary(data, '2026-12', '2026-12-10').debt, 400_00);
  assert.equal(savingsFor(data, '2026-12'), 450_00);
  // Next month the goal needs only $50 more.
  assert.equal(savingsFor(data, '2027-01'), 50_00);
});

test('single-debt payoff matches a hand-checked amortization', () => {
  const sim = simulatePayoff([debt('a', 1000_00, 12, 100_00)], { strategy: 'avalanche' });
  assert.ok(sim.feasible);
  assert.equal(sim.months, 11);
  assert.equal(sim.totalInterest, 58_98);
  assert.equal(sim.totalPaid, 1058_98);
  assert.equal(sim.payoffs[0].month, 11);
  assert.equal(sim.timeline[sim.timeline.length - 1].balance, 0);
});

test('avalanche targets the highest APR, snowball the smallest balance', () => {
  const debts = [debt('big', 8000_00, 27, 200_00), debt('small', 1500_00, 6, 40_00)];
  const cmp = comparePayoff(debts, 250_00);
  assert.deepEqual(cmp.avalanche.order, ['big', 'small']);
  assert.deepEqual(cmp.snowball.order, ['small', 'big']);
  assert.ok(cmp.avalanche.totalInterest < cmp.snowball.totalInterest, 'avalanche pays less interest');
  assert.ok(cmp.snowball.payoffs[0].month < cmp.avalanche.payoffs[0].month, 'snowball gets the first win sooner');
  assert.equal(cmp.snowball.payoffs[0].id, 'small');
  assert.ok(cmp.minimum.totalInterest > cmp.avalanche.totalInterest);
  assert.equal(cmp.recommended, 'avalanche');
  assert.equal(cmp.reason, 'saves-interest');
});

test('paid-off minimums roll over so the monthly payment stays constant', () => {
  const debts = [debt('big', 8000_00, 27, 200_00), debt('small', 1500_00, 6, 40_00)];
  const sim = simulatePayoff(debts, { strategy: 'snowball', extra: 250_00 });
  const budget = 490_00;
  for (const point of sim.timeline.slice(1, -1)) assert.equal(point.paid, budget, `month ${point.month}`);
  assert.ok(sim.timeline[sim.timeline.length - 1].paid <= budget);
});

test('payments that never cover interest are reported as infeasible', () => {
  const debts = [debt('x', 10_000_00, 24, 150_00)];
  const sim = simulatePayoff(debts, { strategy: 'minimum' });
  assert.equal(sim.feasible, false);
  const cmp = comparePayoff(debts, 0);
  assert.equal(cmp.reason, 'infeasible');
  assert.ok(comparePayoff(debts, 300_00).avalanche.feasible, 'enough extra makes it payable');
});

test('a single debt or near-identical strategies get sensible recommendations', () => {
  assert.equal(comparePayoff([debt('only', 3000_00, 18, 90_00)], 100_00).reason, 'single');
  const close = comparePayoff([debt('a', 500_00, 19, 25_00), debt('b', 600_00, 20, 25_00)], 100_00);
  assert.equal(close.recommended, 'snowball');
  assert.equal(close.reason, 'quick-wins');
});

test('when both strategies pick the same order, the plan says so', () => {
  const cmp = comparePayoff([debt('card', 28_000_00, 22.9, 1_400_00), debt('car', 145_000_00, 7.4, 3_900_00)], 2_000_00);
  assert.ok(cmp.sameOrder);
  assert.equal(cmp.reason, 'same-order');
  assert.equal(cmp.difference, 0);
});

test('what-if scenarios get faster with more money', () => {
  const debts = [debt('big', 5000_00, 25, 100_00), debt('small', 1000_00, 10, 50_00)];
  const rows = extraScenarios(debts, 'avalanche', 0);
  assert.equal(rows.length, 5);
  for (let i = 1; i < rows.length; i++) {
    assert.ok(rows[i].months <= rows[i - 1].months);
    assert.ok(rows[i].totalInterest < rows[i - 1].totalInterest);
  }
});

test('debt stats weight the APR by balance', () => {
  const stats = debtStats([debt('a', 1000_00, 10, 50_00), debt('b', 3000_00, 20, 90_00), debt('paid', 0, 30, 10_00)]);
  assert.equal(stats.count, 2);
  assert.equal(stats.totalBalance, 4000_00);
  assert.equal(stats.totalMinimum, 140_00);
  assert.equal(stats.weightedApr, 17.5);
  assert.equal(stats.monthlyInterest, Math.round(1000_00 * 10 / 1200) + Math.round(3000_00 * 20 / 1200));
});

test('bill due dates clamp to short months and respect frequency', () => {
  const monthly = { frequency: 'monthly', dueDay: 31, dueMonth: 1 };
  assert.ok(billDueOn(monthly, '2027-02-28'));
  assert.ok(!billDueOn(monthly, '2027-02-27'));
  assert.ok(billDueOn(monthly, '2027-03-31'));
  const yearly = { frequency: 'yearly', dueDay: 15, dueMonth: 3 };
  assert.ok(billDueOn(yearly, '2027-03-15'));
  assert.ok(!billDueOn(yearly, '2027-04-15'));
  const quarterly = { frequency: 'quarterly', dueDay: 1, dueMonth: 1 };
  assert.ok(billDueOn(quarterly, '2027-04-01'));
  assert.ok(billDueOn(quarterly, '2026-10-01'));
  assert.ok(!billDueOn(quarterly, '2027-05-01'));
  const twice = { frequency: 'semimonthly', dueDay: 1, dueMonth: 1 };
  assert.ok(billDueOn(twice, '2027-01-01') && billDueOn(twice, '2027-01-16'));
  assert.ok(!billDueOn({ frequency: 'weekly', dueDay: 1, dueMonth: 1 }, '2027-01-01'));
});

test('upcoming payments list due items and only flag tracked ones as overdue', () => {
  const data = createEmptyData();
  const bill = (id, dueDay, paid = {}, autopay = false) => ({ id, name: id, amount: 50_00, frequency: 'monthly', dueDay, dueMonth: 1, categoryId: 'phone', autopay, paid });
  data.bills.push(bill('soon', 14), bill('untracked-past', 2), bill('tracked-past', 3, { '2026-11': true }), bill('autopay-past', 4, {}, true));
  data.debts.push(debt('card', 500_00, 20, 25_00, { dueDay: 20 }));
  const items = upcomingPayments(data, '2026-12-10', 14);
  const names = items.map((i) => i.name);
  assert.ok(names.includes('soon'));
  assert.ok(names.includes('card'));
  assert.ok(!names.includes('untracked-past'));
  assert.ok(!names.includes('autopay-past'));
  const tracked = items.find((i) => i.name === 'tracked-past');
  assert.ok(tracked && tracked.overdue);
});

test('plan vs actual compares year-to-date spending', () => {
  const data = createEmptyData();
  data.transactions.push(tx('2027-01-05', 300_00), tx('2027-02-05', 450_00), tx('2026-12-30', 999_00));
  const plan = { year: 2027, categories: { groceries: 400_00 }, debt: [], income: 0, bills: 0, savings: 0 };
  const result = planVsActual(data, plan, '2027-02-20');
  assert.equal(result.months, 2);
  assert.ok(result.inProgress);
  const row = result.rows.find((r) => r.id === 'groceries');
  assert.equal(row.planned, 800_00);
  assert.equal(row.actual, 750_00);
  assert.equal(row.difference, 50_00);
  assert.equal(planVsActual(data, { ...plan, year: 2028 }, '2027-02-20'), null);
});

test('needs / wants / savings split for the 50/30/20 check', () => {
  const data = createEmptyData();
  data.incomes.push({ id: 'pay', name: 'Pay', amount: 4000_00, frequency: 'monthly' });
  data.bills.push({ id: 'rent', name: 'Rent', amount: 1600_00, frequency: 'monthly', dueDay: 1, dueMonth: 1, categoryId: 'housing', autopay: true, paid: {} });
  data.bills.push({ id: 'tv', name: 'Streaming', amount: 20_00, frequency: 'monthly', dueDay: 1, dueMonth: 1, categoryId: 'subscriptions', autopay: true, paid: {} });
  data.debts.push(debt('card', 1000_00, 20, 100_00));
  data.transactions.push(tx('2026-11-05', 400_00), tx('2026-11-06', 380_00, 'dining'));
  const split = needsWantsSavings(data, '2026-11');
  assert.equal(split.needs, 1600_00 + 400_00 + 100_00);
  assert.equal(split.wants, 20_00 + 380_00);
  assert.equal(split.savings, 4000_00 - 2100_00 - 400_00);
  assert.equal(split.needsPct, 0.525);
});

test('year review totals spending by month and category', () => {
  const data = createEmptyData();
  data.transactions.push(tx('2026-03-01', 100_00), tx('2026-03-15', 50_00, 'dining'), tx('2026-07-01', 300_00), tx('2025-12-31', 1_00));
  const review = yearReview(data, 2026, '2026-12-13');
  assert.equal(review.total, 450_00);
  assert.equal(review.spending[2], 150_00);
  assert.equal(review.peakMonth, '2026-07');
  assert.equal(review.byCategory.groceries, 400_00);
  // History starts Dec 2025, so all 12 months of 2026 count.
  assert.equal(review.monthsCounted, 12);
});

test('goal progress works out the monthly amount needed', () => {
  const goal = { id: 'g', name: 'Car', kind: 'savings', target: 1200_00, targetDate: '2027-06', monthly: 100_00, contributions: [{ id: 'c', date: '2026-12-01', amount: 200_00 }] };
  const p = goalProgress(goal, '2026-12-13');
  assert.equal(p.saved, 200_00);
  assert.equal(p.months, 6);
  assert.equal(p.requiredMonthly, Math.ceil(1000_00 / 6));
  assert.ok(!p.done);
});

test('insights flag overspending and minimums that do not cover interest', () => {
  const data = createEmptyData();
  data.incomes.push({ id: 'pay', name: 'Pay', amount: 1000_00, frequency: 'monthly' });
  data.bills.push({ id: 'rent', name: 'Rent', amount: 900_00, frequency: 'monthly', dueDay: 1, dueMonth: 1, categoryId: 'housing', autopay: true, paid: {} });
  data.debts.push(debt('card', 5000_00, 30, 100_00));
  data.transactions.push(tx('2026-12-02', 200_00));
  const notes = insights(data, '2026-12-10', { money: (c) => `$${(c / 100).toFixed(2)}` });
  const titles = notes.map((n) => n.title).join(' | ');
  assert.ok(/over for this month/.test(titles), titles);
  assert.ok(/doesn't cover interest/.test(titles), titles);
  assert.ok(/more than half your income/.test(titles), titles);
});

// ---------- Trips, holidays and the next-year forecast ----------

const bill = (name, amount, frequency, dueMonth = 1, categoryId = 'housing') => ({ id: name, name, amount, frequency, dueDay: 1, dueMonth, categoryId, autopay: true, paid: {} });
const event = (name, month, amount, extra = {}) => ({ id: name, name, type: 'expense', month, anchor: null, year: null, amount, categoryId: 'travel', ...extra });

test('Easter dates are computed for any year', () => {
  assert.equal(easterSunday(2025), '2025-04-20');
  assert.equal(easterSunday(2026), '2026-04-05');
  assert.equal(easterSunday(2027), '2027-03-28');
  assert.equal(easterSunday(2028), '2028-04-16');
  assert.equal(easterSunday(2029), '2029-04-01');
  assert.equal(easterSunday(2030), '2030-04-21');
});

test('events repeat every year, once, or move with Easter', () => {
  const data = createEmptyData();
  data.events.push(
    event('Summer', 7, 20_000_00),
    event('Easter', 4, 3_000_00, { anchor: 'easter' }),
    event('Rome', 10, 9_000_00, { year: 2027 }),
    event('Holiday pay', 6, 38_000_00, { type: 'income', categoryId: 'income' }),
  );
  assert.deepEqual(eventsInMonth(data, '2027-07').map((e) => e.name), ['Summer']);
  assert.deepEqual(eventsInMonth(data, '2027-03').map((e) => e.name), ['Easter'], 'Easter 2027 is in March');
  assert.deepEqual(eventsInMonth(data, '2028-04').map((e) => e.name), ['Easter'], 'Easter 2028 is in April');
  assert.deepEqual(eventsInMonth(data, '2027-10').map((e) => e.name), ['Rome']);
  assert.deepEqual(eventsInMonth(data, '2028-10'), [], 'one-off events do not repeat');
  const upcoming = upcomingEvents(data, '2026-12-13', 24);
  const summer = upcoming.find((u) => u.event.name === 'Summer');
  assert.equal(summer.key, '2027-07');
  assert.equal(summer.monthsAway, 7);
  assert.equal(summer.setAside, Math.ceil(20_000_00 / 7));
  assert.equal(upcoming.filter((u) => u.event.name === 'Summer').length, 2, 'two summers within 24 months');
  // Only the next occurrence of each expense counts toward this year's set-aside.
  assert.equal(monthlySetAside(data, '2026-12-13'), Math.ceil(20_000_00 / 7) + Math.ceil(3_000_00 / 3) + Math.ceil(9_000_00 / 10));
});

test('bills land in the months they are due', () => {
  assert.equal(billAmountInMonth(bill('Rent', 12_000_00, 'monthly'), 5), 12_000_00);
  assert.equal(billAmountInMonth(bill('Insurance', 7_800_00, 'yearly', 3), 3), 7_800_00);
  assert.equal(billAmountInMonth(bill('Insurance', 7_800_00, 'yearly', 3), 4), 0);
  assert.equal(billAmountInMonth(bill('Water', 900_00, 'quarterly', 2), 11), 900_00);
  assert.equal(billAmountInMonth(bill('Water', 900_00, 'quarterly', 2), 12), 0);
});

test('the forecast follows last year month by month, with salary, trips and extra income', () => {
  const data = createEmptyData();
  data.incomes.push({ id: 'pay', name: 'Salary', amount: 40_000_00, frequency: 'monthly' });
  data.bills.push(bill('Rent', 12_000_00, 'monthly'), bill('Car insurance', 7_800_00, 'yearly', 3, 'insurance'));
  data.debts.push(debt('card', 3_000_00, 0, 1_000_00));
  data.settings.payoff = { strategy: 'avalanche', extra: 0 };
  for (let m = 1; m <= 11; m++) data.transactions.push(tx(`2026-${String(m).padStart(2, '0')}-10`, 5_000_00));
  data.transactions.push(tx('2026-07-12', 15_000_00, 'travel'), tx('2026-12-05', 9_000_00, 'gifts'));
  data.events.push(event('Summer trip', 7, 20_000_00), event('Holiday pay', 6, 30_000_00, { type: 'income', categoryId: 'income' }));
  const f = forecastYear(data, { year: 2027, method: 'seasonal', inflationPct: 10, raisePct: 5 }, '2026-12-20');
  assert.equal(f.salary, 42_000_00);
  assert.equal(f.monthsFromHistory, 11, 'Jan-Nov 2026 are complete; December is still in progress');
  assert.equal(f.months[0].categories.groceries, 5_500_00, 'last January plus 10% prices');
  assert.equal(f.months[6].categories.travel, 20_000_00, 'the planned trip replaces last July\'s travel');
  assert.equal(f.months[5].income, 42_000_00 + 30_000_00, 'holiday pay arrives in June');
  assert.equal(f.months[2].bills, 12_000_00 + 7_800_00, 'yearly insurance lands in March');
  assert.equal(f.months[1].bills, 12_000_00);
  assert.deepEqual(f.months.slice(0, 4).map((m) => m.debt), [1_000_00, 1_000_00, 1_000_00, 0], 'debt is gone after 3 payments');
  assert.equal(f.months[11].fromHistory, false, 'December 2026 is incomplete, so the average is used');
  assert.equal(f.totals.income, 42_000_00 * 12 + 30_000_00);
  assert.equal(f.totals.leftover, f.months.reduce((a, m) => a + m.leftover, 0));
  assert.equal(f.monthly.groceries.length, 12);
  const flat = forecastYear(data, { year: 2027, method: 'seasonal', inflationPct: 0, overrides: { groceries: 4_000_00 } }, '2026-12-20');
  assert.ok(flat.months.every((m) => m.categories.groceries === 4_000_00), 'an override sets a flat monthly amount');
  const average = forecastYear(data, { year: 2027, method: 'avg3', inflationPct: 0 }, '2026-12-20');
  assert.equal(average.monthsFromHistory, 0);
  assert.equal(average.months[0].categories.groceries, 5_000_00);
});

test('plan vs actual uses month-by-month plans when saved', () => {
  const data = createEmptyData();
  data.transactions.push(tx('2027-01-05', 300_00), tx('2027-02-05', 900_00));
  const monthly = { groceries: [400_00, 1_000_00, ...Array(10).fill(400_00)] };
  const result = planVsActual(data, { year: 2027, categories: { groceries: 450_00 }, monthly }, '2027-02-20');
  const row = result.rows.find((r) => r.id === 'groceries');
  assert.equal(row.planned, 1_400_00);
  assert.equal(row.actual, 1_200_00);
});

test('spending spikes are spotted for holiday planning', () => {
  const data = createEmptyData();
  for (let m = 1; m <= 11; m++) data.transactions.push(tx(`2026-${String(m).padStart(2, '0')}-03`, 4_000_00), tx(`2026-${String(m).padStart(2, '0')}-04`, 300_00, 'travel'));
  data.transactions.push(tx('2026-07-15', 12_000_00, 'travel'));
  const spikes = seasonalSpikes(data, '2026-12-13');
  assert.equal(spikes.length, 1);
  assert.equal(spikes[0].key, '2026-07');
  assert.equal(spikes[0].categoryId, 'travel');
});

test('repeating charges that are not bills are detected', () => {
  const data = createEmptyData();
  data.bills.push({ ...bill('Netflix', 179_00, 'monthly'), categoryId: 'subscriptions' });
  for (const m of ['2026-09', '2026-10', '2026-11', '2026-12']) {
    data.transactions.push({ ...tx(`${m}-04`, 119_00, 'subscriptions'), note: 'SPOTIFY P1234ABC' });
    data.transactions.push({ ...tx(`${m}-09`, 179_00, 'subscriptions'), note: 'NETFLIX.COM' });
    // Groceries: several visits a month at different amounts - not a subscription.
    data.transactions.push({ ...tx(`${m}-12`, 640_00), note: 'REMA 1000' }, { ...tx(`${m}-20`, 655_00), note: 'REMA 1000' });
  }
  const found = detectRecurringCharges(data, '2026-12-13');
  assert.equal(found.length, 1, JSON.stringify(found));
  assert.ok(found[0].name.startsWith('SPOTIFY'));
  assert.equal(found[0].amount, 119_00);
  assert.equal(found[0].yearly, 1_428_00);
});

test('net worth and the health checklist', () => {
  const data = createEmptyData();
  data.assets.push({ id: 'a', name: 'Savings', kind: 'savings', value: 50_000_00 });
  data.debts.push(debt('card', 20_000_00, 21, 1_000_00), debt('student', 200_000_00, 4, 2_000_00, { kind: 'student_loan' }));
  assert.deepEqual(netWorth(data), { assets: 50_000_00, debts: 220_000_00, net: -170_000_00 });
  data.incomes.push({ id: 'pay', name: 'Salary', amount: 30_000_00, frequency: 'monthly' });
  const checks = Object.fromEntries(healthCheck(data, '2026-12-13').map((c) => [c.id, c]));
  assert.equal(Object.keys(checks).length, 7);
  assert.equal(checks['high-interest'].ok, false);
  assert.ok(checks['high-interest'].detail.includes('card'));
  assert.equal(checks['consumer-debt'].ok, true, 'student loans are not counted as consumer debt');
  assert.equal(checks.irregular.ok, false);
  data.events.push(event('Summer', 7, 10_000_00));
  assert.equal(Object.fromEntries(healthCheck(data, '2026-12-13').map((c) => [c.id, c])).irregular.ok, true);
});

// ---------- Bill payments, paydays and the activity list ----------

const mbill = (id, amount, dueDay, extra = {}) => ({
  id, name: id, amount, frequency: 'monthly', dueDay, dueMonth: 1, categoryId: 'housing', autopay: false, paid: {}, payments: [], ...extra,
});
const salary = (extra = {}) => ({ id: 'pay', name: 'Salary', amount: 32000_00, frequency: 'monthly', payDay: 15, payDate: '', payEarly: true, ...extra });

test('weekday and daysBetween use the calendar, not the clock', () => {
  assert.equal(weekday('2026-12-14'), 1); // Monday
  assert.equal(weekday('2026-11-15'), 0); // Sunday
  assert.equal(daysBetween('2026-12-14', '2026-12-15'), 1);
  assert.equal(daysBetween('2026-12-31', '2027-01-15'), 15);
  assert.equal(daysBetween('2026-03-28', '2026-03-30'), 2); // across a clock change
});

test('monthly paydays move to the Friday before a weekend', () => {
  assert.deepEqual(payDates(salary(), '2026-11-01', '2027-03-01'), ['2026-11-13', '2026-12-15', '2027-01-15', '2027-02-15']);
  assert.deepEqual(payDates(salary({ payEarly: false }), '2026-11-01', '2026-12-01'), ['2026-11-15']);
  // The 31st means the last day of shorter months; 1 Jan 2028 is a Saturday, so it is paid 31 Dec.
  assert.deepEqual(payDates(salary({ payDay: 31 }), '2027-02-01', '2027-05-01'), ['2027-02-26', '2027-03-31', '2027-04-30']);
  assert.deepEqual(payDates(salary({ payDay: 1 }), '2027-12-20', '2028-01-10'), ['2027-12-31']);
  assert.deepEqual(payDates(salary({ payDay: 0 }), '2026-11-01', '2027-03-01'), [], 'no payday set');
});

test('twice-a-month, every-2-weeks, quarterly and yearly paydays', () => {
  assert.deepEqual(payDates(salary({ frequency: 'semimonthly' }), '2027-01-01', '2027-03-01'), ['2027-01-15', '2027-01-29', '2027-02-15', '2027-02-26']);
  const biweekly = salary({ frequency: 'biweekly', payDay: 0, payDate: '2026-12-04' });
  assert.deepEqual(payDates(biweekly, '2026-12-10', '2027-01-10'), ['2026-12-18', '2027-01-01']);
  assert.deepEqual(payDates(biweekly, '2026-11-01', '2026-11-25'), ['2026-11-06', '2026-11-20'], 'works back from the date given');
  assert.deepEqual(payDates(biweekly, '2026-12-18', '2026-12-19'), ['2026-12-18'], 'from is inclusive');
  const quarterly = salary({ frequency: 'quarterly', payDate: '2026-02-20' });
  assert.deepEqual(payDates(quarterly, '2026-01-01', '2027-01-01'), ['2026-02-20', '2026-05-20', '2026-08-20', '2026-11-20']);
  const yearly = salary({ frequency: 'yearly', payDate: '2025-06-14' });
  assert.deepEqual(payDates(yearly, '2026-01-01', '2027-01-01'), ['2026-06-12'], '14 June 2026 is a Sunday');
});

test('until payday: the last pay minus what the period owes and what was spent since', () => {
  const data = createEmptyData();
  data.incomes.push(salary());
  data.bills.push(mbill('rent', 12000_00, 1), mbill('power', 1500_00, 20));
  data.debts.push(debt('card', 20000_00, 22.9, 1500_00, { dueDay: 10, payments: [{ id: 'p1', date: '2026-12-10', amount: 1500_00, note: '' }] }));
  data.goals.push({ id: 'g', name: 'Buffer', kind: 'emergency', target: 50000_00, targetDate: '', monthly: 1000_00, contributions: [] });
  data.transactions.push(
    tx('2026-11-12', 999_00), // before payday (13 Nov, moved from Sunday 15 Nov): not counted
    tx('2026-11-20', 850_00), tx('2026-12-08', 2300_00, 'shopping'), tx('2026-12-14', 89_00, 'dining'),
    tx('2026-12-01', 500_00, 'income', 'income'),
  );
  const p = payPeriod(data, '2026-12-14');
  assert.equal(p.start, '2026-11-13');
  assert.equal(p.end, '2026-12-15');
  assert.equal(p.daysLeft, 1);
  assert.equal(p.paychecks, 32000_00);
  assert.equal(p.extraIncome, 500_00);
  assert.equal(p.bills, 13500_00);
  assert.equal(p.debt, 1500_00);
  assert.equal(p.savings, 1000_00);
  assert.equal(p.spending, 3239_00);
  assert.equal(p.left, 32500_00 - 13500_00 - 1500_00 - 1000_00 - 3239_00);
  assert.equal(p.perDay, p.left);

  // On payday a new period starts, and the money is spread over the whole month.
  const fresh = payPeriod(data, '2026-12-15');
  assert.equal(fresh.start, '2026-12-15');
  assert.equal(fresh.end, '2027-01-15');
  assert.equal(fresh.daysLeft, 31);
  assert.equal(fresh.spending, 0);
  assert.equal(fresh.perDay, Math.floor(fresh.left / 31));
});

test('until payday counts a pay period\'s share when paid every two weeks', () => {
  const data = createEmptyData();
  data.incomes.push(salary({ frequency: 'biweekly', amount: 15000_00, payDay: 0, payDate: '2026-12-04' }));
  data.bills.push(mbill('rent', 13000_00, 1));
  data.transactions.push(tx('2026-12-05', 1000_00));
  const p = payPeriod(data, '2026-12-10');
  assert.equal(p.start, '2026-12-04');
  assert.equal(p.end, '2026-12-18');
  assert.equal(p.daysLeft, 8);
  assert.equal(p.paychecks, 15000_00);
  assert.equal(p.bills, 6000_00, '12/26 of a month of rent');
  assert.equal(p.left, 8000_00);
  assert.equal(p.perDay, 1000_00);
});

test('without a payday there is no pay period', () => {
  const data = createEmptyData();
  data.incomes.push(salary({ payDay: 0 }));
  assert.equal(payPeriod(data, '2026-12-14'), null);
});

test('a bill marked paid is a payment: recorded, or assumed on its due date', () => {
  const rent = mbill('rent', 12000_00, 1, { paid: { '2026-11': true, '2026-12': true }, payments: [{ month: '2026-12', date: '2026-12-02', amount: 12100_00 }] });
  assert.deepEqual(billPayment(rent, '2026-12'), { month: '2026-12', date: '2026-12-02', amount: 12100_00, assumed: false });
  assert.deepEqual(billPayment(rent, '2026-11'), { month: '2026-11', date: '2026-11-01', amount: 12000_00, assumed: true });
  assert.equal(billPayment(rent, '2026-10'), null);
  // A monthly bill counts what was actually paid; other months its usual amount.
  assert.equal(billCostInMonth(rent, '2026-12'), 12100_00);
  assert.equal(billCostInMonth(rent, '2026-11'), 12000_00);
  const yearly = mbill('insurance', 6000_00, 10, { frequency: 'yearly', dueMonth: 3, paid: { '2026-03': true }, payments: [{ month: '2026-03', date: '2026-03-09', amount: 6000_00 }] });
  assert.equal(billCostInMonth(yearly, '2026-03'), 500_00, 'yearly bills stay spread over the year');

  const data = createEmptyData();
  data.incomes.push(salary());
  data.bills.push(rent);
  assert.equal(monthSummary(data, '2026-12', '2026-12-14').bills, 12100_00);
});

test('the activity list shows spending, bills paid, debt payments and savings together', () => {
  const data = createEmptyData();
  data.transactions.push(tx('2026-12-03', 450_00, 'dining'), tx('2026-12-05', 200_00, 'income', 'income'), tx('2026-11-30', 99_00));
  data.bills.push(mbill('rent', 12000_00, 1, { paid: { '2026-12': true }, payments: [{ month: '2026-12', date: '2026-12-01', amount: 12000_00 }] }));
  data.debts.push(debt('card', 5000_00, 20, 500_00, { payments: [{ id: 'p1', date: '2026-12-10', amount: 500_00, note: 'Min' }] }));
  data.goals.push({ id: 'g', name: 'Trip', kind: 'savings', target: 1000_00, targetDate: '', monthly: 0, contributions: [{ id: 'c1', date: '2026-12-12', amount: 300_00 }, { id: 'c2', date: '2026-12-13', amount: -50_00 }] });
  const list = moneyActivity(data, { from: '2026-12-01', to: '2026-12-31' });
  assert.deepEqual(list.map((e) => `${e.date} ${e.kind}`), [
    '2026-12-13 saving', '2026-12-12 saving', '2026-12-10 debt', '2026-12-05 income', '2026-12-03 expense', '2026-12-01 bill',
  ]);
  assert.equal(list.find((e) => e.kind === 'debt').note, 'Min');
  assert.deepEqual(activityTotals(list), { spent: 450_00, income: 200_00, bills: 12000_00, debt: 500_00, saved: 250_00 });
  assert.equal(moneyActivity(data).length, 7, 'every month');
});

test('scheduled payments list each bill once a month and debts with a minimum', () => {
  const data = createEmptyData();
  data.bills.push(mbill('rent', 12000_00, 1, { paid: { '2026-12': true } }), mbill('gym', 300_00, 5, { frequency: 'semimonthly' }), mbill('lunch', 100_00, 1, { frequency: 'weekly' }));
  data.debts.push(debt('card', 5000_00, 20, 500_00, { dueDay: 31 }), debt('done', 0, 20, 500_00));
  const due = scheduledPayments(data, '2026-12');
  assert.deepEqual(due.map((p) => `${p.date} ${p.id} ${p.paid}`), ['2026-12-01 rent true', '2026-12-05 gym false', '2026-12-31 card false']);
  assert.equal(due[1].amount, 600_00, 'both halves of a twice-a-month bill');
});

test('quick add suggests the places and categories you use most lately', () => {
  const t = (date, amount, note, categoryId = 'groceries') => ({ id: `${date}${note}${amount}`, date, amount, note, categoryId, type: 'expense' });
  const transactions = [
    t('2026-12-01', 300_00, 'REMA 1000 Grünerløkka'), t('2026-12-08', 280_00, 'Rema 1000 Torshov'), t('2026-12-12', 90_00, 'REMA 1000 Grünerløkka'),
    t('2026-12-03', 89_00, 'Espresso House', 'dining'), t('2026-12-10', 89_00, 'Espresso House', 'dining'),
    t('2026-12-05', 1200_00, 'Elkjøp', 'shopping'),
    t('2026-05-01', 50_00, 'Old shop', 'shopping'), // too long ago
    t('2026-12-06', -100_00, 'Refund', 'shopping'), // refunds aren't suggested
    { id: 'i', date: '2026-12-02', amount: 500_00, note: 'Gift', categoryId: 'income', type: 'income' },
  ];
  assert.deepEqual(frequentMerchants(transactions, '2026-12-14'), [
    { note: 'REMA 1000 Grünerløkka', categoryId: 'groceries', count: 3 },
    { note: 'Espresso House', categoryId: 'dining', count: 2 },
    { note: 'Elkjøp', categoryId: 'shopping', count: 1 },
  ]);
  assert.deepEqual(frequentCategories(transactions, '2026-12-14'), ['groceries', 'dining', 'shopping']);
});

test('bills can be paid ahead: next month\'s show up within a month', () => {
  const data = createEmptyData();
  data.bills.push(
    mbill('rent', 12000_00, 1, { paid: { '2026-12': true } }),
    mbill('power', 1500_00, 20),
    mbill('phone', 399_00, 18, { paid: { '2026-12': true, '2027-01': true } }),
  );
  data.debts.push(debt('card', 5000_00, 20, 500_00, { dueDay: 10 }));
  const soon = toPaySoon(data, '2026-12-14');
  assert.deepEqual(soon.map((p) => `${p.id} ${p.date} for ${p.month}`), [
    'card 2026-12-10 for 2026-12', // this month's, not paid yet
    'power 2026-12-20 for 2026-12',
    'rent 2027-01-01 for 2027-01', // December's is paid: January's can be paid ahead
  ]); // January's power bill (the 20th) is more than a month away
  assert.equal(billMonthToPay(data.bills[0], '2026-12-14'), '2027-01');
  assert.equal(billMonthToPay(data.bills[1], '2026-12-14'), '2026-12');
  assert.equal(billMonthToPay(data.bills[2], '2026-12-14'), null, 'paid for both months');
  // A yearly bill due next month is paid for next month.
  const yearly = mbill('insurance', 6000_00, 5, { frequency: 'yearly', dueMonth: 1 });
  assert.equal(billMonthToPay(yearly, '2026-12-14'), '2027-01');
});

test('carry-over moves what is left (or overspent) of a budget into the next months', () => {
  const data = createEmptyData();
  data.budgets = { groceries: 4000_00, dining: 1000_00 };
  data.rollover = { groceries: '2026-10' };
  data.transactions = [
    tx('2026-09-05', 9999_00), // before carry-over started: ignored
    tx('2026-10-05', 3000_00), // 1000 left
    tx('2026-11-05', 4500_00), // 500 over
    tx('2026-12-05', 1000_00),
    tx('2026-11-06', 100_00, 'dining'),
  ];
  const row = (key, id) => budgetRows(data, key, '2026-12-14').find((r) => r.category.id === id);
  assert.equal(row('2026-10', 'groceries').carried, 0, 'nothing carried into the first month');
  assert.equal(row('2026-11', 'groceries').carried, 1000_00);
  const dec = row('2026-12', 'groceries');
  assert.equal(dec.carried, 500_00, '1000 left in October, 500 overspent in November');
  assert.equal(dec.available, 4500_00);
  assert.equal(dec.left, 3500_00);
  assert.ok(dec.rollover);
  const dining = row('2026-12', 'dining');
  assert.equal(dining.carried, 0, 'carry-over is off for dining');
  assert.equal(dining.left, 1000_00);
  assert.equal(carriedInto('2026-10', 0, '2026-12', () => 0), 0, 'no budget, nothing to carry');
  assert.equal(carriedInto('2000-01', 10_00, '2026-12', () => 0), 120 * 10_00, 'at most ten years back');
});

test('over-budget insights count what carried over', () => {
  const data = createEmptyData();
  data.budgets = { groceries: 1000_00 };
  data.rollover = { groceries: '2026-11' };
  data.transactions = [tx('2026-11-05', 1300_00), tx('2026-12-05', 1000_00)]; // 300 overspent in November
  const notes = insights(data, '2026-12-14', { money: (c) => String(c / 100) });
  assert.ok(notes.some((n) => n.title === 'Groceries is 300 over budget'), JSON.stringify(notes.map((n) => n.title)));
});

test('your own payoff order decides which debt gets the extra', () => {
  const debts = [debt('big', 8000_00, 27, 200_00), debt('family', 3000_00, 0, 100_00), debt('small', 1500_00, 6, 40_00)];
  const sim = simulatePayoff(debts, { strategy: 'custom', extra: 250_00, order: ['family'] });
  assert.deepEqual(sim.order, ['family', 'big', 'small'], 'listed first, then the rest by interest rate');
  assert.equal(sim.payoffs[0].id, 'family');
  const cmp = comparePayoff(debts, 250_00, ['family', 'small', 'big']);
  assert.deepEqual(cmp.custom.order, ['family', 'small', 'big']);
  assert.ok(cmp.custom.totalInterest > cmp.avalanche.totalInterest, 'a 0% loan first costs more interest');
  const rows = extraScenarios(debts, 'custom', 250_00, [0, 100_00], ['family']);
  assert.ok(rows[1].months <= rows[0].months);
});

test('spending breakdown groups the month by category, bills included unless asked not to', () => {
  const data = createEmptyData();
  data.transactions = [
    tx('2026-12-02', 50000, 'groceries'), tx('2026-12-05', 30000, 'groceries'), tx('2026-12-06', 20000, 'transportation'),
    tx('2026-12-07', -20000, 'transportation'), // a refund cancels it out: not shown
    tx('2026-11-30', 99900, 'dining'), // another month
    tx('2026-12-08', 70000, 'in-vipps', 'income'),
  ];
  const bill = (id, categoryId, paid) => ({ id, name: id, amount: 900000, frequency: 'monthly', dueDay: 1, categoryId, paid, payments: Object.keys(paid).map((month) => ({ month, date: `${month}-01`, amount: 900000 })), autopay: false });
  data.bills = [bill('rent', 'housing', { '2026-12': true }), bill('power', 'utilities', {})]; // power not paid yet: not counted
  const all = spendingBreakdown(data, '2026-12');
  assert.deepEqual(all, [{ id: 'housing', value: 900000 }, { id: 'groceries', value: 80000 }]);
  assert.deepEqual(spendingBreakdown(data, '2026-12', { bills: false }), [{ id: 'groceries', value: 80000 }]);
});

test('income breakdown groups one-off income by type', () => {
  const list = [
    tx('2026-12-01', 50000, 'in-vipps', 'income'), tx('2026-12-10', 25000, 'in-vipps', 'income'),
    tx('2026-12-24', 100000, 'in-birthday', 'income'), tx('2026-12-03', 9900, 'groceries'),
    tx('2027-01-01', 5000, 'in-gift', 'income'),
  ];
  assert.deepEqual(incomeBreakdown(list, '2026-12'), [{ id: 'in-birthday', value: 100000 }, { id: 'in-vipps', value: 75000 }]);
  assert.deepEqual(incomeBreakdown(list, '2026-10'), []);
});

test('pie slices: seven colors, then one muted slice for everything else', () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({ name: `c${i}`, value: 1000 - i * 10 }));
  const slices = pieSlices(rows);
  assert.equal(slices.length, 8);
  assert.deepEqual(slices.slice(0, 7).map((x) => x.cls), ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7']);
  assert.equal(slices[7].name, 'Everything else');
  assert.equal(slices[7].value, 930 + 920 + 910);
  // Eight or fewer: all shown by name, the eighth muted; zero and refunds left out.
  const eight = pieSlices([...rows.slice(0, 8), { name: 'zero', value: 0 }]);
  assert.equal(eight.length, 8);
  assert.equal(eight[7].name, 'c7');
  assert.equal(eight[7].cls, 'p-muted');
});

test('pay that arrives early starts the pay period that day, until the next payday', () => {
  const data = createEmptyData();
  data.incomes = [salary()];
  // Payday is Tuesday 15 December. Before the pay is recorded, Monday the 14th is still November's period.
  let p = payPeriod(data, '2026-12-14');
  assert.equal(p.start, '2026-11-13');
  assert.equal(p.end, '2026-12-15');
  // The pay came on the 14th: the period runs from the 14th to 15 January, with that pay in it.
  recordPayArrival(data.incomes[0], '2026-12-15', '2026-12-14');
  p = payPeriod(data, '2026-12-14');
  assert.equal(p.start, '2026-12-14');
  assert.equal(p.end, '2027-01-15');
  assert.equal(p.paychecks, 32000_00);
  // And it stays that way through the month.
  assert.equal(payPeriod(data, '2027-01-14').start, '2026-12-14');
  assert.equal(payPeriod(data, '2027-01-15').start, '2027-01-15');
});

test('"Pay arrived" is offered in the days before payday, until it is recorded', () => {
  const income = salary();
  assert.equal(payExpectedSoon(income, '2026-12-10'), '2026-12-15');
  assert.equal(payExpectedSoon(income, '2026-12-08'), null, 'a week before: too early');
  assert.equal(payExpectedSoon(income, '2026-12-15'), null, 'on payday itself the period has started');
  recordPayArrival(income, '2026-12-15', '2026-12-11');
  assert.equal(payExpectedSoon(income, '2026-12-12'), null);
  assert.deepEqual(income.arrivals, [{ due: '2026-12-15', date: '2026-12-11' }]);
  // Recording again for the same payday replaces it.
  recordPayArrival(income, '2026-12-15', '2026-12-14');
  assert.deepEqual(income.arrivals, [{ due: '2026-12-15', date: '2026-12-14' }]);
});

test('the payday a pay stands for: the next within 10 days, or one just before when it is late', () => {
  assert.equal(paydayDueFor(salary(), '2026-12-13'), '2026-12-15');
  assert.equal(paydayDueFor(salary(), '2026-12-15'), '2026-12-15');
  assert.equal(paydayDueFor(salary(), '2026-12-17'), '2026-12-15');
  assert.equal(paydayDueFor(salary(), '2026-12-01'), null);
});

test('a new job paid on the 20th: one longer period from the last old pay to the first new one', () => {
  const old = salary();
  // Changed on 5 January; the last pay on the 15th comes 15 January, the first on the 20th in February.
  const changed = { ...old, payDay: 20, since: '2027-02-20', arrivals: arrivalsAfterScheduleChange(old, '2027-01-05', '2027-01-15') };
  assert.deepEqual(changed.arrivals.map((a) => a.date), ['2026-11-13', '2026-12-15', '2027-01-15']);
  const data = createEmptyData();
  data.incomes = [changed];
  let p = payPeriod(data, '2027-01-10');
  assert.equal(p.start, '2026-12-15');
  assert.equal(p.end, '2027-01-15');
  p = payPeriod(data, '2027-01-25');
  assert.equal(p.start, '2027-01-15');
  assert.equal(p.end, '2027-02-19', '20 February 2027 is a Saturday: paid the Friday before');
  assert.equal(p.paychecks, 32000_00, 'one pay in the longer period');
  // No pay on 20 January: the new day only counts from the first new payday.
  assert.deepEqual(paydaysFor(changed, '2027-01-01', '2027-02-01'), ['2027-01-15']);
  assert.equal(payPeriod(data, '2027-02-22').start, '2027-02-19');
  assert.equal(payPeriod(data, '2027-02-22').end, '2027-03-19');
  // Early pay works the same on the new day.
  recordPayArrival(changed, '2027-03-19', '2027-03-17');
  assert.equal(payPeriod(data, '2027-03-17').start, '2027-03-17');
  assert.equal(payPeriod(data, '2027-03-17').end, '2027-04-20');
});

test('next month is forecast from last month, with the bills, paydays and trips due then', () => {
  const data = createEmptyData();
  data.incomes.push(salary(), { id: 'side', name: 'Tutoring', amount: 2_000_00, frequency: 'monthly' });
  data.bills.push(bill('Rent', 12_000_00, 'monthly'), bill('Car insurance', 7_800_00, 'yearly', 1, 'insurance'), bill('Water', 900_00, 'quarterly', 2));
  data.debts.push(debt('card', 600_00, 0, 1_000_00), debt('paid off', 0, 0, 500_00));
  data.goals.push({ id: 'g', name: 'Buffer', target: 50_000_00, monthly: 1_500_00, targetDate: null, contributions: [] });
  data.budgets.groceries = 4_000_00;
  data.transactions.push(
    tx('2026-11-03', 4_500_00), tx('2026-11-20', 300_00, 'dining'), tx('2026-11-22', 100_00, 'dining'),
    tx('2026-11-25', 2_000_00, 'travel'), tx('2026-11-26', 500_00, 'gifts', 'income'),
    tx('2026-10-05', 3_000_00), tx('2026-09-05', 3_000_00),
    tx('2026-12-02', 1_100_00), tx('2026-12-09', 1_100_00),
  );
  data.events.push(event('Ski trip', 1, 6_000_00));

  const f = forecastNextMonth(data, '2026-12-14', {});
  assert.equal(f.key, '2027-01');
  assert.equal(f.basis, 'last', 'mid-month, last month is the starting point');
  assert.equal(f.basisKey, '2026-11');
  assert.deepEqual(f.incomes.find((i) => i.id === 'pay').paydays, ['2027-01-15']);
  assert.equal(f.salary, 32_000_00 + 2_000_00, 'income without a payday counts its monthly amount');
  assert.equal(f.billTotal, 12_000_00 + 7_800_00, 'yearly insurance is due in January; quarterly water is not');
  assert.ok(f.bills.find((b) => b.id === 'Car insurance').occasional);
  assert.equal(f.debt, 600_00, 'a debt nearly paid off needs only its balance; a cleared one nothing');
  assert.equal(f.savings, 1_500_00);
  const row = (id) => f.rows.find((r) => r.id === id);
  assert.equal(row('groceries').forecast, 4_500_00);
  assert.equal(row('groceries').budget, 4_000_00);
  assert.equal(row('dining').forecast, 400_00);
  assert.equal(row('travel').forecast, 6_000_00, 'the planned trip replaces last month\'s travel');
  assert.ok(row('travel').planned);
  assert.equal(row('travel').before, 2_000_00);
  assert.equal(f.rows[0].id, 'travel', 'biggest first');
  assert.equal(f.spending, 4_500_00 + 400_00 + 6_000_00);
  assert.equal(f.leftover, 34_000_00 - 19_800_00 - 600_00 - 1_500_00 - 10_900_00);
  assert.equal(f.previous.key, '2026-11');
  assert.equal(f.previous.spending, 6_900_00);

  const projected = forecastNextMonth(data, '2026-12-14', { basis: 'current' });
  assert.equal(projected.basis, 'current');
  assert.equal(projected.rows.find((r) => r.id === 'groceries').forecast, Math.round(2_200_00 * 31 / 14), 'this month so far, scaled to 31 days');
  assert.equal(forecastNextMonth(data, '2026-12-05', { basis: 'current' }).basis, 'last', 'too early in the month to scale up');
  assert.equal(forecastNextMonth(data, '2026-12-22', {}).basis, 'current', 'late in the month, this month is used');

  const average = forecastNextMonth(data, '2026-12-14', { basis: 'avg3' });
  assert.equal(average.basisMonths, 3);
  assert.equal(average.rows.find((r) => r.id === 'groceries').forecast, Math.round((4_500_00 + 3_000_00 + 3_000_00) / 3));

  const empty = forecastNextMonth(createEmptyData(), '2026-12-14', {});
  assert.equal(empty.hasHistory, false);
  assert.equal(empty.leftover, 0);
});

test('next month counts pay that arrives early and every payday that month', () => {
  const data = createEmptyData();
  data.incomes.push(salary(), { id: 'wk', name: 'Shifts', amount: 1_000_00, frequency: 'biweekly', payDate: '2027-04-02' });
  // 15 May 2027 is a Saturday, so it is paid Friday 14 May; shifts pay on 14 and 28 May.
  const may = forecastNextMonth(data, '2027-04-14', {});
  assert.deepEqual(may.incomes.find((i) => i.id === 'pay').paydays, ['2027-05-14']);
  assert.deepEqual(may.incomes.find((i) => i.id === 'wk').paydays, ['2027-05-14', '2027-05-28']);
  // April has three biweekly paydays, and a recorded early arrival moves the salary date.
  recordPayArrival(data.incomes[0], '2027-04-15', '2027-04-13');
  const april = forecastNextMonth(data, '2027-03-10', {});
  assert.deepEqual(april.incomes.find((i) => i.id === 'pay').paydays, ['2027-04-13']);
  assert.equal(april.incomes.find((i) => i.id === 'wk').amount, 3_000_00);
  assert.equal(april.income, 32_000_00 + 3_000_00);
});

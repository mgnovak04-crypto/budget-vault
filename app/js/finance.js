// Budget math. Pure functions over the data model: money is integer cents, dates
// are 'YYYY-MM-DD' strings and months are 'YYYY-MM' strings. Nothing here touches
// the DOM, so it is unit-tested in both the browser and Node (see tests/).

import { merchantKey } from './csv.js';

export const FREQUENCIES = {
  weekly: { label: 'Weekly', perMonth: 52 / 12 },
  biweekly: { label: 'Every 2 weeks', perMonth: 26 / 12 },
  semimonthly: { label: 'Twice a month', perMonth: 2 },
  monthly: { label: 'Monthly', perMonth: 1 },
  quarterly: { label: 'Every 3 months', perMonth: 1 / 3 },
  yearly: { label: 'Yearly', perMonth: 1 / 12 },
};

const sum = (list, fn = (x) => x) => list.reduce((total, item) => total + fn(item), 0);
const pad = (n) => String(n).padStart(2, '0');

/** Converts a recurring amount to its average monthly equivalent. */
export function toMonthly(amount, frequency) {
  return Math.round(amount * (FREQUENCIES[frequency]?.perMonth ?? 1));
}

// ---------- Months & dates ----------

export function monthOf(iso) {
  return iso.slice(0, 7);
}
export function monthIndex(key) {
  const [y, m] = key.split('-').map(Number);
  return y * 12 + (m - 1);
}
export function fromMonthIndex(index) {
  const y = Math.floor(index / 12);
  return `${y}-${pad(index - y * 12 + 1)}`;
}
export function addMonths(key, n) {
  return fromMonthIndex(monthIndex(key) + n);
}
/** Number of months from a to b (b - a). */
export function monthDiff(a, b) {
  return monthIndex(b) - monthIndex(a);
}
export function daysInMonth(key) {
  const [y, m] = key.split('-').map(Number);
  return new Date(y, m, 0).getDate();
}
/** The `count` months ending at endKey, oldest first. */
export function monthsEnding(endKey, count) {
  const out = [];
  for (let i = count - 1; i >= 0; i--) out.push(addMonths(endKey, -i));
  return out;
}
export function addDays(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(y, m - 1, d + n);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// ---------- Income, bills, spending ----------

export function recurringIncome(data) {
  return sum(data.incomes, (i) => toMonthly(i.amount, i.frequency));
}

export function fixedBills(data) {
  return sum(data.bills, (b) => toMonthly(b.amount, b.frequency));
}

/**
 * What a bill counts for in a month: its usual monthly share, or - for a monthly bill
 * marked paid with a different amount, like a higher electricity bill - what was paid.
 */
export function billCostInMonth(bill, key) {
  if (bill.frequency === 'monthly' && bill.paid[key] === true) {
    const recorded = (bill.payments || []).find((p) => p.month === key);
    if (recorded) return recorded.amount;
  }
  return toMonthly(bill.amount, bill.frequency);
}

export function billsForMonth(data, key) {
  return sum(data.bills, (b) => billCostInMonth(b, key));
}

export function spendingByCategory(transactions, key) {
  const out = {};
  for (const t of transactions) {
    if (t.type === 'expense' && t.date.startsWith(key)) out[t.categoryId] = (out[t.categoryId] || 0) + t.amount;
  }
  return out;
}

/** Biggest first, and only what's above zero (refunds can bring a category to zero). */
function sortedEntries(totals) {
  return Object.entries(totals)
    .filter(([, value]) => value > 0)
    .map(([id, value]) => ({ id, value }))
    .sort((a, b) => b.value - a.value || a.id.localeCompare(b.id));
}

/**
 * Where a month's money went, by category: day-to-day spending (refunds net off) plus,
 * unless bills is false, the bills marked paid that month - the same money the
 * Transactions page lists.
 */
export function spendingBreakdown(data, key, { bills = true } = {}) {
  const totals = {};
  for (const a of moneyActivity(data, { from: `${key}-01`, to: `${key}-31` })) {
    if (a.kind === 'expense' || (bills && a.kind === 'bill')) totals[a.categoryId] = (totals[a.categoryId] || 0) + a.amount;
  }
  return sortedEntries(totals);
}

/** A month's one-off income by income type (regular pay is counted separately). */
export function incomeBreakdown(transactions, key) {
  const totals = {};
  for (const t of transactions) {
    if (t.type === 'income' && t.date.startsWith(key)) totals[t.categoryId] = (totals[t.categoryId] || 0) + t.amount;
  }
  return sortedEntries(totals);
}

export function monthTotals(transactions, key) {
  let income = 0;
  let expense = 0;
  for (const t of transactions) {
    if (!t.date.startsWith(key)) continue;
    if (t.type === 'income') income += t.amount;
    else expense += t.amount;
  }
  return { income, expense };
}

function firstMonth(transactions, type) {
  let first = null;
  for (const t of transactions) {
    if (type && t.type !== type) continue;
    const key = monthOf(t.date);
    if (!first || key < first) first = key;
  }
  return first;
}

/**
 * Average monthly spending per category over the `months` months ending at
 * endMonth (inclusive). Months before your first transaction are not counted,
 * so a new user's averages aren't diluted by empty months.
 */
export function categoryAverages(transactions, { endMonth, months }) {
  const empty = { months: 0, fromMonth: null, toMonth: endMonth, byCategory: {}, total: 0 };
  const first = firstMonth(transactions, 'expense');
  if (!first || first > endMonth) return empty;
  let start = addMonths(endMonth, -(months - 1));
  if (start < first) start = first;
  const count = monthDiff(start, endMonth) + 1;
  const totals = {};
  let grand = 0;
  for (const t of transactions) {
    if (t.type !== 'expense') continue;
    const key = monthOf(t.date);
    if (key < start || key > endMonth) continue;
    totals[t.categoryId] = (totals[t.categoryId] || 0) + t.amount;
    grand += t.amount;
  }
  const byCategory = {};
  for (const [id, total] of Object.entries(totals)) byCategory[id] = Math.round(total / count);
  return { months: count, fromMonth: start, toMonth: endMonth, byCategory, total: Math.round(grand / count) };
}

/** Average one-off income (paychecks are counted separately as recurring income). */
export function averageExtraIncome(transactions, { endMonth, months }) {
  const first = firstMonth(transactions);
  if (!first || first > endMonth) return 0;
  let start = addMonths(endMonth, -(months - 1));
  if (start < first) start = first;
  const count = monthDiff(start, endMonth) + 1;
  let total = 0;
  for (const t of transactions) {
    const key = monthOf(t.date);
    if (t.type === 'income' && key >= start && key <= endMonth) total += t.amount;
  }
  return Math.round(total / count);
}

// ---------- Debts & goals ----------

export function paymentsIn(debt, key) {
  return sum(debt.payments, (p) => (p.date.startsWith(key) ? p.amount : 0));
}

export function monthlyInterest(debt) {
  return Math.round((debt.balance * debt.apr) / 1200);
}

export function debtStats(debts) {
  const active = debts.filter((d) => d.balance > 0);
  const totalBalance = sum(active, (d) => d.balance);
  return {
    count: active.length,
    totalBalance,
    totalMinimum: sum(active, (d) => d.minPayment),
    weightedApr: totalBalance ? sum(active, (d) => d.balance * d.apr) / totalBalance : 0,
    monthlyInterest: sum(active, monthlyInterest),
    totalStart: sum(debts, (d) => d.startBalance),
  };
}

/** Debt payments for a month: what you've paid, or at least the minimum still due. */
export function debtPaymentsFor(data, key) {
  return sum(data.debts, (d) => Math.max(paymentsIn(d, key), d.balance > 0 ? d.minPayment : 0));
}

export function goalSaved(goal) {
  return sum(goal.contributions, (c) => c.amount);
}

export function contributionsIn(goal, key) {
  return sum(goal.contributions, (c) => (c.date.startsWith(key) ? c.amount : 0));
}

/** Savings for a month: what you've moved, or at least your planned monthly amount. */
export function savingsFor(data, key) {
  return sum(data.goals, (g) => {
    const added = contributionsIn(g, key);
    const before = goalSaved(g) - added;
    const planned = Math.max(0, Math.min(g.monthly, g.target - before));
    return Math.max(added, planned);
  });
}

/** Months left until a goal's target month (at least 1), or null without a date. */
export function monthsUntil(targetMonth, todayIso) {
  if (!targetMonth) return null;
  return Math.max(1, monthDiff(monthOf(todayIso), targetMonth));
}

export function goalProgress(goal, todayIso) {
  const saved = goalSaved(goal);
  const remaining = Math.max(0, goal.target - saved);
  const months = monthsUntil(goal.targetDate, todayIso);
  return {
    saved,
    remaining,
    fraction: goal.target > 0 ? Math.min(1, saved / goal.target) : 0,
    months,
    requiredMonthly: months ? Math.ceil(remaining / months) : null,
    done: goal.target > 0 && saved >= goal.target,
  };
}

// ---------- The month at a glance ----------

export function monthSummary(data, key, todayIso) {
  const currentKey = monthOf(todayIso);
  const recurring = recurringIncome(data);
  const totals = monthTotals(data.transactions, key);
  const income = recurring + totals.income;
  const bills = billsForMonth(data, key);
  const debt = debtPaymentsFor(data, key);
  const savings = savingsFor(data, key);
  const spending = totals.expense;
  const committed = bills + debt + savings;
  const available = income - committed;
  const leftover = available - spending;
  const dim = daysInMonth(key);
  const isCurrent = key === currentKey;
  const isPast = key < currentKey;
  const day = isCurrent ? Number(todayIso.slice(8, 10)) : isPast ? dim : 0;
  const daysLeft = isCurrent ? dim - day + 1 : isPast ? 0 : dim;
  const hasProjection = isCurrent && day >= 5;
  const projectedSpending = hasProjection ? Math.max(spending, Math.round((spending / day) * dim)) : spending;
  return {
    key,
    isCurrent,
    isPast,
    income,
    recurringIncome: recurring,
    extraIncome: totals.income,
    bills,
    debt,
    savings,
    spending,
    committed,
    available,
    leftover,
    daysInMonth: dim,
    dayOfMonth: day,
    daysLeft,
    safePerDay: daysLeft > 0 ? Math.max(0, Math.floor(leftover / daysLeft)) : 0,
    hasProjection,
    projectedSpending,
    projectedLeftover: available - projectedSpending,
  };
}

/**
 * What a category with carry-over on brings into month `key`: each month from the one
 * carry-over started in up to the month before, its budget minus what was spent. Money
 * left over adds to the next month; overspending takes from it, like an envelope.
 * `spentIn(month)` gives that category's spending in a month.
 */
export function carriedInto(start, budget, key, spentIn) {
  if (!start || !budget || key <= start) return 0;
  let carried = 0;
  // At most 10 years back, so a forgotten setting can't make this slow.
  for (let m = start < addMonths(key, -120) ? addMonths(key, -120) : start; m < key; m = addMonths(m, 1)) {
    carried += budget - spentIn(m);
  }
  return carried;
}

/**
 * Each category's budget for a month. `carried` is what carry-over brings in (0 when
 * it's off), `available` the budget plus that, and `left` what remains after spending.
 */
export function budgetRows(data, key, todayIso) {
  const byMonth = new Map(); // "YYYY-MM|category" -> spent
  for (const t of data.transactions) {
    if (t.type !== 'expense') continue;
    const k = `${t.date.slice(0, 7)}|${t.categoryId}`;
    byMonth.set(k, (byMonth.get(k) || 0) + t.amount);
  }
  const avg = categoryAverages(data.transactions, { endMonth: addMonths(monthOf(todayIso), -1), months: 3 });
  const rollover = data.rollover || {};
  return data.categories.map((category) => {
    const budget = data.budgets[category.id] || 0;
    const spent = byMonth.get(`${key}|${category.id}`) || 0;
    const carried = carriedInto(rollover[category.id], budget, key, (m) => byMonth.get(`${m}|${category.id}`) || 0);
    const available = budget + carried;
    return {
      category,
      budget,
      rollover: Boolean(budget && rollover[category.id]),
      carried,
      available,
      left: available - spent,
      spent,
      avg3: avg.byCategory[category.id] || 0,
    };
  });
}

// ---------- Debt payoff planner ----------

/**
 * Simulates paying off debts month by month.
 *   avalanche - minimums on everything, every extra dollar to the highest APR
 *   snowball  - minimums on everything, every extra dollar to the smallest balance
 *   minimum   - minimum payments only, no extra and no rollover
 * In avalanche/snowball the total monthly payment stays the same, so when a debt
 * is paid off its minimum "rolls over" to the next target.
 */
export function simulatePayoff(debts, { strategy = 'avalanche', extra = 0, order: chosenOrder = [], maxMonths = 600 } = {}) {
  const items = debts
    .filter((d) => d.balance > 0)
    .map((d) => ({
      id: d.id,
      name: d.name,
      balance: d.balance,
      apr: d.apr,
      rate: Math.max(0, d.apr) / 1200,
      min: Math.max(0, d.minPayment),
      paidOff: 0,
    }));
  const result = {
    strategy,
    extra: strategy === 'minimum' ? 0 : Math.max(0, extra),
    months: 0,
    totalInterest: 0,
    totalPaid: 0,
    feasible: true,
    payoffs: [],
    order: [],
    timeline: [{ month: 0, balance: sum(items, (d) => d.balance), paid: 0, interest: 0 }],
  };
  if (!items.length) return result;

  const rolling = strategy !== 'minimum';
  const order = [...items].sort(strategy === 'snowball'
    ? (a, b) => a.balance - b.balance || b.apr - a.apr
    : (a, b) => b.apr - a.apr || a.balance - b.balance);
  if (strategy === 'custom') {
    // Your order first; debts it doesn't list yet follow, highest interest first.
    const rank = (d) => { const i = chosenOrder.indexOf(d.id); return i < 0 ? Infinity : i; };
    order.sort((a, b) => (rank(a) === rank(b) ? 0 : rank(a) - rank(b)));
  }
  result.order = order.map((d) => d.id);
  const budget = sum(items, (d) => d.min) + result.extra;

  for (let month = 1; month <= maxMonths; month++) {
    let interest = 0;
    let paid = 0;
    for (const d of items) {
      if (d.balance <= 0) continue;
      const i = Math.round(d.balance * d.rate);
      d.balance += i;
      interest += i;
    }
    let pool = rolling ? budget : Infinity;
    for (const d of items) {
      if (d.balance <= 0) continue;
      const pay = Math.min(d.min, d.balance, pool);
      d.balance -= pay;
      pool -= pay;
      paid += pay;
    }
    if (rolling) {
      for (const d of order) {
        if (pool <= 0) break;
        if (d.balance <= 0) continue;
        const pay = Math.min(pool, d.balance);
        d.balance -= pay;
        pool -= pay;
        paid += pay;
      }
    }
    result.totalInterest += interest;
    result.totalPaid += paid;
    for (const d of items) {
      if (d.balance <= 0 && !d.paidOff) {
        d.paidOff = month;
        result.payoffs.push({ id: d.id, name: d.name, month });
      }
    }
    const remaining = sum(items, (d) => d.balance);
    result.timeline.push({ month, balance: remaining, paid, interest });
    if (remaining <= 0) {
      result.months = month;
      return result;
    }
  }
  result.feasible = false;
  result.months = maxMonths;
  return result;
}

/**
 * Runs all three strategies and recommends one: avalanche when it saves a
 * meaningful amount (at least a quarter of one month's debt payments - so the
 * rule works in any currency), otherwise snowball for its quicker wins.
 */
export function comparePayoff(debts, extra, order = []) {
  const avalanche = simulatePayoff(debts, { strategy: 'avalanche', extra });
  const custom = simulatePayoff(debts, { strategy: 'custom', extra, order });
  const snowball = simulatePayoff(debts, { strategy: 'snowball', extra });
  const minimum = simulatePayoff(debts, { strategy: 'minimum' });
  const active = debts.filter((d) => d.balance > 0);
  const monthlyBudget = sum(active, (d) => d.minPayment) + Math.max(0, extra);
  const difference = snowball.totalInterest - avalanche.totalInterest;
  const sameOrder = avalanche.order.join() === snowball.order.join();
  let recommended = 'avalanche';
  let reason;
  if (!avalanche.feasible) {
    reason = 'infeasible';
  } else if (active.length <= 1) {
    reason = 'single';
  } else if (sameOrder) {
    reason = 'same-order';
  } else if (difference >= Math.max(1, monthlyBudget * 0.25)) {
    reason = 'saves-interest';
  } else {
    recommended = 'snowball';
    reason = 'quick-wins';
  }
  return {
    avalanche,
    snowball,
    custom,
    minimum,
    recommended,
    reason,
    difference,
    sameOrder,
  };
}

/** Rounds to two significant figures: 4,937 -> 4,900; 122.5 -> 120. */
function niceAmount(cents) {
  if (cents <= 0) return 0;
  const units = cents / 100;
  const magnitude = 10 ** Math.max(0, Math.floor(Math.log10(units)) - 1);
  return Math.round(units / magnitude) * magnitude * 100;
}

/**
 * "What if I paid more?" - debt-free time and interest for extra amounts. The
 * steps scale with your current monthly payment (10%, 25%, 50%, 100% more), so
 * they make sense in kroner, dollars or euros alike.
 */
export function extraScenarios(debts, strategy, baseExtra, steps, order = []) {
  const budget = sum(debts.filter((d) => d.balance > 0), (d) => d.minPayment) + baseExtra;
  const adds = steps || [...new Set([0, ...[0.1, 0.25, 0.5, 1].map((f) => niceAmount(budget * f))])];
  return adds.map((add) => {
    const sim = simulatePayoff(debts, { strategy, extra: baseExtra + add, order });
    return { add, extra: baseExtra + add, months: sim.months, feasible: sim.feasible, totalInterest: sim.totalInterest };
  });
}

// ---------- Upcoming bills ----------

function effectiveDay(dueDay, iso) {
  return Math.min(dueDay, daysInMonth(monthOf(iso)));
}

export function billDueOn(bill, iso) {
  const day = Number(iso.slice(8, 10));
  const month = Number(iso.slice(5, 7));
  const due = effectiveDay(bill.dueDay, iso);
  switch (bill.frequency) {
    case 'monthly':
      return day === due;
    case 'semimonthly': {
      const second = bill.dueDay + 15 <= 31 ? bill.dueDay + 15 : bill.dueDay - 15;
      return day === due || day === effectiveDay(second, iso);
    }
    case 'quarterly':
      return day === due && (((month - bill.dueMonth) % 3) + 3) % 3 === 0;
    case 'yearly':
      return day === due && month === bill.dueMonth;
    default:
      return false; // weekly / every-2-weeks bills have no fixed calendar day
  }
}

/**
 * Bills and debt payments due in the next `days` days, plus earlier ones this
 * month that look unpaid. "Overdue" is only reported for items you track (a bill
 * you've marked paid before, a debt you've recorded payments for), so people who
 * don't tick things off aren't nagged.
 */
export function upcomingPayments(data, todayIso, days = 14) {
  const out = [];
  const start = `${monthOf(todayIso)}-01`;
  const end = addDays(todayIso, days - 1);
  for (let date = start; date <= end; date = addDays(date, 1)) {
    const key = monthOf(date);
    const past = date < todayIso;
    for (const bill of data.bills) {
      if (!billDueOn(bill, date)) continue;
      const paid = bill.paid[key] === true;
      const tracked = !bill.autopay && Object.keys(bill.paid).length > 0;
      if (past && (paid || !tracked)) continue;
      out.push({ kind: 'bill', id: bill.id, name: bill.name, date, amount: bill.amount, autopay: bill.autopay, paid, overdue: past });
    }
    for (const debt of data.debts) {
      if (debt.balance <= 0 || effectiveDay(debt.dueDay, date) !== Number(date.slice(8, 10))) continue;
      const paid = paymentsIn(debt, key) >= debt.minPayment;
      if (past && (paid || debt.payments.length === 0)) continue;
      out.push({ kind: 'debt', id: debt.id, name: debt.name, date, amount: debt.minPayment, paid, overdue: past });
    }
  }
  return out;
}

// ---------- Bill payments ----------

/** The first day a bill is due in a month, or null (weekly and every-2-weeks bills have no set day). */
export function billDueDate(bill, key) {
  const days = daysInMonth(key);
  for (let d = 1; d <= days; d++) {
    const iso = `${key}-${pad(d)}`;
    if (billDueOn(bill, iso)) return iso;
  }
  return null;
}

/** What one month of a bill usually costs (both halves of a twice-a-month bill). */
export function billChargeForMonth(bill) {
  if (bill.frequency === 'semimonthly') return bill.amount * 2;
  if (bill.frequency === 'weekly' || bill.frequency === 'biweekly') return toMonthly(bill.amount, bill.frequency);
  return bill.amount;
}

/**
 * The payment of a bill for a month marked paid: the one recorded, or - for a month
 * marked paid before payments were recorded - its due date and usual amount.
 */
export function billPayment(bill, key) {
  if (bill.paid[key] !== true) return null;
  const recorded = (bill.payments || []).find((p) => p.month === key);
  if (recorded) return { ...recorded, assumed: false };
  return { month: key, date: billDueDate(bill, key) || `${key}-01`, amount: billChargeForMonth(bill), assumed: true };
}

/** Every bill and debt payment due in a month, with whether it has been paid. */
export function scheduledPayments(data, key) {
  const out = [];
  const seen = new Set();
  const days = daysInMonth(key);
  for (let d = 1; d <= days; d++) {
    const date = `${key}-${pad(d)}`;
    for (const bill of data.bills) {
      if (!billDueOn(bill, date) || seen.has(bill.id)) continue;
      seen.add(bill.id); // a twice-a-month bill is ticked off once a month
      out.push({ kind: 'bill', id: bill.id, name: bill.name, date, amount: billChargeForMonth(bill), autopay: bill.autopay, paid: bill.paid[key] === true });
    }
    for (const debt of data.debts) {
      if (debt.balance <= 0 || debt.minPayment <= 0 || effectiveDay(debt.dueDay, date) !== d) continue;
      out.push({ kind: 'debt', id: debt.id, name: debt.name, date, amount: Math.min(debt.minPayment, debt.balance), paid: paymentsIn(debt, key) >= debt.minPayment });
    }
  }
  return out;
}

/**
 * What to pay soon: this month's unpaid bills and debt payments (including any past
 * their due date), and bills due within `days` that belong to next month, so a bill
 * can be paid - and ticked off - ahead of time. Each item says which month it is for.
 * (A debt payment counts in the month it's made, so debts are this month's only.)
 */
export function toPaySoon(data, todayIso, days = 31) {
  const key = monthOf(todayIso);
  const until = addDays(todayIso, days);
  const now = scheduledPayments(data, key).filter((p) => !p.paid).map((p) => ({ ...p, month: key }));
  const next = addMonths(key, 1);
  const ahead = scheduledPayments(data, next)
    .filter((p) => p.kind === 'bill' && !p.paid && p.date <= until)
    .map((p) => ({ ...p, month: next }));
  return [...now, ...ahead];
}

/** The month a bill would be paid for now: this month's if it isn't paid yet, otherwise next month's (paying ahead). */
export function billMonthToPay(bill, todayIso) {
  const key = monthOf(todayIso);
  const next = addMonths(key, 1);
  const dueNow = billDueDate(bill, key) || !billDueDate(bill, next);
  if (dueNow && !bill.paid[key]) return key;
  return bill.paid[next] ? null : next;
}

// ---------- Paydays ----------

function dayNumber(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / 86_400_000;
}
/** Days from a to b (b - a). */
export function daysBetween(a, b) {
  return dayNumber(b) - dayNumber(a);
}
/** 0 = Sunday ... 6 = Saturday. */
export function weekday(iso) {
  return (((dayNumber(iso) + 4) % 7) + 7) % 7; // 1970-01-01 was a Thursday
}
function dayIn(key, day) {
  return `${key}-${pad(Math.min(day, daysInMonth(key)))}`;
}

/** True when an income says when it is paid (otherwise paydays aren't known). */
export function hasPaySchedule(income) {
  if (income.frequency === 'monthly' || income.frequency === 'semimonthly') return income.payDay >= 1;
  return Boolean(income.payDate);
}

/** The two days of the month a twice-a-month income (or bill) falls on, e.g. 15 -> [15, 30]. */
export function twiceMonthlyDays(day) {
  const second = day + 15 <= 31 ? day + 15 : day - 15;
  return [Math.min(day, second), Math.max(day, second)];
}

/**
 * An income's paydays from `from` (inclusive) to `to` (exclusive). Monthly, twice-a-month,
 * quarterly and yearly pay that falls on a Saturday or Sunday moves to the Friday before
 * when income.payEarly is set (as most employers pay).
 */
export function payDates(income, from, to) {
  if (!hasPaySchedule(income) || from >= to) return [];
  const f = income.frequency;
  if (f === 'weekly' || f === 'biweekly') {
    const step = f === 'weekly' ? 7 : 14;
    const offset = ((daysBetween(income.payDate, from) % step) + step) % step;
    const out = [];
    for (let d = offset ? addDays(from, step - offset) : from; d < to; d = addDays(d, step)) out.push(d);
    return out;
  }
  const nominal = [];
  const last = monthOf(addDays(to, 3));
  for (let key = monthOf(addDays(from, -3)); key <= last; key = addMonths(key, 1)) {
    if (f === 'monthly') nominal.push(dayIn(key, income.payDay));
    else if (f === 'semimonthly') nominal.push(...twiceMonthlyDays(income.payDay).map((d) => dayIn(key, d)));
    else {
      const every = f === 'quarterly' ? 3 : 12;
      const offset = Number(key.slice(5, 7)) - Number(income.payDate.slice(5, 7));
      if (((offset % every) + every) % every === 0) nominal.push(dayIn(key, Number(income.payDate.slice(8, 10))));
    }
  }
  const shift = [-2, 0, 0, 0, 0, 0, -1]; // Sunday and Saturday -> Friday
  const paid = nominal.map((d) => (income.payEarly ? addDays(d, shift[weekday(d)]) : d));
  return [...new Set(paid)].filter((d) => d >= from && d < to).sort();
}

/** Scheduled paydays, leaving out the ones before the schedule's start (income.since). */
function scheduledPaydays(income, from, to) {
  const dates = payDates(income, from, to);
  // A first payday on a weekend can be paid the Friday before: allow for that.
  return income.since ? dates.filter((d) => d >= addDays(income.since, -3)) : dates;
}

/**
 * The days pay arrives, from `from` (inclusive) to `to` (exclusive): the schedule, with
 * each payday moved to the day it actually arrived when that was recorded (pay that
 * comes on the 13th instead of the 15th), plus recorded paydays that are no longer on
 * the schedule (the last pay from an old job).
 */
export function paydaysFor(income, from, to) {
  if (from >= to) return [];
  const arrivals = income.arrivals || [];
  const arrived = new Map(arrivals.map((a) => [a.due, a.date]));
  const scheduled = scheduledPaydays(income, addDays(from, -35), addDays(to, 35));
  const onSchedule = new Set(scheduled);
  const dates = scheduled.map((d) => arrived.get(d) || d);
  for (const a of arrivals) {
    if (!onSchedule.has(a.due) && !scheduledPaydays(income, a.due, addDays(a.due, 1)).length) dates.push(a.date);
  }
  return [...new Set(dates)].filter((d) => d >= from && d < to).sort();
}

/**
 * The scheduled payday that pay arriving on `date` stands for: the next one within 10
 * days (pay that came early), or else the one up to 5 days before (pay that came late).
 */
export function paydayDueFor(income, date) {
  return scheduledPaydays(income, date, addDays(date, 11))[0]
    || scheduledPaydays(income, addDays(date, -5), date).pop()
    || null;
}

export const PAY_EARLY_DAYS = 6; // "Pay arrived" is offered this many days before payday

/**
 * The coming payday whose pay may already have arrived, while it's within
 * PAY_EARLY_DAYS days and not recorded yet; null otherwise.
 */
export function payExpectedSoon(income, todayIso) {
  if (!hasPaySchedule(income)) return null;
  const due = scheduledPaydays(income, addDays(todayIso, 1), addDays(todayIso, PAY_EARLY_DAYS + 1))[0];
  if (!due || (income.arrivals || []).some((a) => a.due === due)) return null;
  return due;
}

/** Records that the pay due on `due` arrived on `date` (mutates the income). */
export function recordPayArrival(income, due, date) {
  income.arrivals = [...(income.arrivals || []).filter((a) => a.due !== due), { due, date }]
    .sort((a, b) => a.due.localeCompare(b.due)).slice(-36);
}

/**
 * A change of payday (a new job): the old schedule's paydays up to and including
 * lastOld are kept as recorded paydays of their own, so the pay period runs from the
 * last old pay to the first new one. Returns the arrivals for the changed income.
 */
export function arrivalsAfterScheduleChange(oldIncome, todayIso, lastOld) {
  if (!lastOld) return [];
  return paydaysFor(oldIncome, addDays(todayIso, -62), addDays(lastOld, 1)).map((d) => ({ due: d, date: d }));
}

const PERIOD_SPAN = { weekly: 10, biweekly: 17, semimonthly: 20, monthly: 35, quarterly: 95, yearly: 370 };

/**
 * The money for the stretch from your last payday to your next one (your main income's
 * schedule): the pay received, minus bills, debt payments and savings for the period,
 * minus what's been spent since payday, spread over the days until the next payday.
 * Bills, minimum payments and savings count their share for one pay period (all of a
 * month's when you're paid monthly), like the month view. Null without a pay schedule.
 */
export function payPeriod(data, todayIso) {
  const scheduled = data.incomes.filter((i) => i.amount > 0 && hasPaySchedule(i));
  if (!scheduled.length) return null;
  const main = scheduled.reduce((a, b) => (toMonthly(b.amount, b.frequency) > toMonthly(a.amount, a.frequency) ? b : a));
  const span = PERIOD_SPAN[main.frequency];
  // A changed schedule can leave a longer gap (last pay at the old job to the first
  // at the new one), so look a little further both ways.
  const start = paydaysFor(main, addDays(todayIso, -span - 62), addDays(todayIso, 1)).pop();
  const end = paydaysFor(main, addDays(todayIso, 1), addDays(todayIso, span + 62))[0];
  if (!start || !end) return null;
  const factor = 1 / FREQUENCIES[main.frequency].perMonth;
  const within = (iso) => iso >= start && iso < end;
  const share = (monthly) => Math.round(monthly * factor);

  const paychecks = sum(data.incomes, (i) => (hasPaySchedule(i)
    ? paydaysFor(i, start, end).length * i.amount
    : share(toMonthly(i.amount, i.frequency))));
  const extraIncome = sum(data.transactions, (t) => (t.type === 'income' && within(t.date) ? t.amount : 0));
  const spending = sum(data.transactions, (t) => (t.type === 'expense' && within(t.date) ? t.amount : 0));
  const bills = sum(data.bills, (b) => {
    if (factor === 1 && b.frequency === 'monthly') {
      const paid = sum((b.payments || []).filter((p) => b.paid[p.month] && within(p.date)), (p) => p.amount);
      if (paid > 0) return paid;
    }
    return share(toMonthly(b.amount, b.frequency));
  });
  const debt = sum(data.debts, (d) => Math.max(
    sum(d.payments, (p) => (within(p.date) ? p.amount : 0)),
    d.balance > 0 ? share(d.minPayment) : 0,
  ));
  const savings = sum(data.goals, (g) => {
    const added = sum(g.contributions, (c) => (within(c.date) ? c.amount : 0));
    const planned = Math.max(0, Math.min(g.monthly, g.target - (goalSaved(g) - added)));
    return Math.max(added, share(planned));
  });
  const income = paychecks + extraIncome;
  const left = income - bills - debt - savings - spending;
  const daysLeft = Math.max(1, daysBetween(todayIso, end));
  return {
    start, end, main, factor, income, paychecks, extraIncome, bills, debt, savings, spending, left, daysLeft,
    perDay: Math.max(0, Math.floor(left / daysLeft)),
  };
}

// ---------- Everything that moved money ----------

/**
 * Spending and one-off income, bills marked paid, debt payments and money moved to (or
 * taken from) savings goals, newest first. `from` and `to` are inclusive dates.
 *   kind: 'expense' | 'income' | 'bill' | 'debt' | 'saving'
 */
export function moneyActivity(data, { from = '0000-01-01', to = '9999-12-31' } = {}) {
  const out = [];
  const inRange = (iso) => iso >= from && iso <= to;
  for (const t of data.transactions) {
    if (inRange(t.date)) out.push({ kind: t.type, key: `t-${t.id}`, id: t.id, date: t.date, amount: t.amount, title: t.note, categoryId: t.categoryId, note: '', split: Boolean(t.splitId) });
  }
  for (const bill of data.bills) {
    for (const month of Object.keys(bill.paid)) {
      const p = billPayment(bill, month);
      if (p && inRange(p.date)) {
        out.push({ kind: 'bill', key: `b-${bill.id}-${month}`, id: bill.id, month, date: p.date, amount: p.amount, title: bill.name, categoryId: bill.categoryId, note: '', assumed: p.assumed });
      }
    }
  }
  for (const debt of data.debts) {
    for (const p of debt.payments) {
      if (inRange(p.date)) out.push({ kind: 'debt', key: `d-${debt.id}-${p.id}`, id: debt.id, paymentId: p.id, date: p.date, amount: p.amount, title: debt.name, categoryId: null, note: p.note });
    }
  }
  for (const goal of data.goals) {
    for (const c of goal.contributions) {
      if (inRange(c.date)) out.push({ kind: 'saving', key: `g-${goal.id}-${c.id}`, id: goal.id, contributionId: c.id, date: c.date, amount: c.amount, title: goal.name, categoryId: null, note: '' });
    }
  }
  const order = { expense: 0, income: 1, bill: 2, debt: 3, saving: 4 };
  return out.sort((a, b) => b.date.localeCompare(a.date) || order[a.kind] - order[b.kind]);
}

/** Money out and in for a list of activity, by kind. Refunds lower spending; withdrawals lower savings. */
export function activityTotals(list) {
  const totals = { spent: 0, income: 0, bills: 0, debt: 0, saved: 0 };
  for (const a of list) {
    if (a.kind === 'expense') totals.spent += a.amount;
    else if (a.kind === 'income') totals.income += a.amount;
    else if (a.kind === 'bill') totals.bills += a.amount;
    else if (a.kind === 'debt') totals.debt += a.amount;
    else totals.saved += a.amount;
  }
  return totals;
}

// ---------- Quick add ----------

/**
 * Places you buy from most often lately (newest wording and category of each), for
 * one-tap suggestions when adding an expense.
 */
export function frequentMerchants(transactions, todayIso, { days = 120, limit = 6 } = {}) {
  const since = addDays(todayIso, -days);
  const groups = new Map();
  for (const t of transactions) {
    if (t.type !== 'expense' || t.amount <= 0 || !t.note || t.date < since || t.date > todayIso) continue;
    // Grouped by the first word, so "REMA 1000 Torshov" and "Rema 1000 Grünerløkka" are one place.
    const key = (t.note.toLowerCase().match(/\p{L}{2,}/u) || [t.note.toLowerCase()])[0];
    const g = groups.get(key) || { count: 0, latest: t };
    g.count += 1;
    if (t.date >= g.latest.date) g.latest = t;
    groups.set(key, g);
  }
  return [...groups.values()]
    .sort((a, b) => b.count - a.count || b.latest.date.localeCompare(a.latest.date))
    .slice(0, limit)
    .map((g) => ({ note: g.latest.note, categoryId: g.latest.categoryId, count: g.count }));
}

/** The expense categories you use most lately, most used first. */
export function frequentCategories(transactions, todayIso, { days = 120, limit = 6 } = {}) {
  const since = addDays(todayIso, -days);
  const counts = new Map();
  for (const t of transactions) {
    if (t.type === 'expense' && t.date >= since && t.date <= todayIso) counts.set(t.categoryId, (counts.get(t.categoryId) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([id]) => id);
}

// ---------- Health metrics ----------

/** Splits a month into needs / wants / savings (the 50/30/20 guideline). */
export function needsWantsSavings(data, key) {
  const kind = Object.fromEntries(data.categories.map((c) => [c.id, c.kind]));
  const income = recurringIncome(data) + monthTotals(data.transactions, key).income;
  let needs = 0;
  let wants = 0;
  for (const b of data.bills) {
    const monthly = toMonthly(b.amount, b.frequency);
    if (kind[b.categoryId] === 'need') needs += monthly; else wants += monthly;
  }
  for (const [id, amount] of Object.entries(spendingByCategory(data.transactions, key))) {
    if (kind[id] === 'need') needs += amount; else wants += amount;
  }
  // Required minimum payments are a need; anything extra counts toward savings.
  needs += sum(data.debts, (d) => (d.balance > 0 || paymentsIn(d, key) > 0 ? d.minPayment : 0));
  const savings = income - needs - wants;
  const pct = (v) => (income > 0 ? v / income : 0);
  return { income, needs, wants, savings, needsPct: pct(needs), wantsPct: pct(wants), savingsPct: pct(savings) };
}

/** Typical essential monthly costs, for sizing an emergency fund. */
export function essentialMonthly(data, todayIso) {
  const kind = Object.fromEntries(data.categories.map((c) => [c.id, c.kind]));
  const bills = sum(data.bills.filter((b) => kind[b.categoryId] === 'need'), (b) => toMonthly(b.amount, b.frequency));
  const avg = categoryAverages(data.transactions, { endMonth: addMonths(monthOf(todayIso), -1), months: 3 });
  const spending = sum(Object.entries(avg.byCategory), ([id, v]) => (kind[id] === 'need' ? v : 0));
  return bills + spending + debtStats(data.debts).totalMinimum;
}

// ---------- Planned events: trips, holidays, extra income ----------

/** Easter Sunday for a year (Gregorian computus), e.g. 2027 -> '2027-03-28'. */
export function easterSunday(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${year}-${pad(month)}-${pad(day)}`;
}

/** The month (1-12) an event falls in for a given year; Easter moves between March and April. */
export function eventMonth(event, year) {
  return event.anchor === 'easter' ? Number(easterSunday(year).slice(5, 7)) : event.month;
}

export function eventsInMonth(data, key) {
  const year = Number(key.slice(0, 4));
  const month = Number(key.slice(5, 7));
  return data.events.filter((e) => (e.year === null || e.year === year) && eventMonth(e, year) === month);
}

/**
 * Event occurrences over the next `months` months (this month first), with how
 * much to set aside each month from now to have the money ready in time.
 */
export function upcomingEvents(data, todayIso, months = 24) {
  const current = monthOf(todayIso);
  const out = [];
  for (let i = 0; i < months; i++) {
    const key = addMonths(current, i);
    for (const event of eventsInMonth(data, key)) {
      out.push({ event, key, monthsAway: i, setAside: event.type === 'expense' ? Math.ceil(event.amount / Math.max(1, i)) : 0 });
    }
  }
  return out;
}

/** Monthly amount to put aside now so every planned expense in the next year is covered. */
export function monthlySetAside(data, todayIso) {
  const seen = new Set();
  let total = 0;
  for (const item of upcomingEvents(data, todayIso, 12)) {
    if (seen.has(item.event.id) || item.event.type !== 'expense') continue;
    seen.add(item.event.id);
    total += item.setAside;
  }
  return total;
}

/** Months in the past year where a category spiked - e.g. last July's travel. */
export function seasonalSpikes(data, todayIso, categoryIds = ['travel', 'gifts', 'entertainment', 'shopping']) {
  const end = addMonths(monthOf(todayIso), -1);
  const first = firstMonth(data.transactions, 'expense');
  if (!first) return [];
  const usable = monthsEnding(end, 12).filter((k) => k >= first);
  if (usable.length < 3) return [];
  const totals = {};
  for (const t of data.transactions) {
    const key = monthOf(t.date);
    if (t.type !== 'expense' || !usable.includes(key) || !categoryIds.includes(t.categoryId)) continue;
    totals[t.categoryId] = totals[t.categoryId] || {};
    totals[t.categoryId][key] = (totals[t.categoryId][key] || 0) + t.amount;
  }
  const typicalMonth = categoryAverages(data.transactions, { endMonth: end, months: 12 }).total;
  const out = [];
  for (const [id, byMonth] of Object.entries(totals)) {
    const average = sum(usable, (k) => byMonth[k] || 0) / usable.length;
    for (const key of usable) {
      const amount = byMonth[key] || 0;
      if (amount > average * 1.8 && amount > typicalMonth * 0.1) out.push({ categoryId: id, key, amount, average: Math.round(average) });
    }
  }
  return out.sort((a, b) => b.amount - a.amount);
}

// ---------- Next-year forecast ----------

export const FORECAST_METHODS = {
  seasonal: 'Same month last year (seasonal)',
  avg3: '3-month average',
  avg6: '6-month average',
  avg12: '12-month average',
};

/** What a bill actually costs in a given month (yearly bills land in their due month). */
export function billAmountInMonth(bill, month) {
  switch (bill.frequency) {
    case 'monthly': return bill.amount;
    case 'semimonthly': return bill.amount * 2;
    case 'quarterly': return (((month - bill.dueMonth) % 3) + 3) % 3 === 0 ? bill.amount : 0;
    case 'yearly': return month === bill.dueMonth ? bill.amount : 0;
    default: return toMonthly(bill.amount, bill.frequency);
  }
}

/**
 * Forecasts every month of `year` from your inputs:
 *   income   - your salary today (plus an optional raise) and planned extra income
 *              such as holiday pay or a bonus
 *   spending - each category from the same month last year (seasonal), or from a
 *              recent average, plus expected price increases; planned trips and
 *              holidays replace last year's spending in their category that month
 *   bills    - in the months they are actually due
 *   debt     - month-by-month payments from your payoff plan
 *   savings  - your goals' monthly amounts
 * `overrides` fixes a category at a flat monthly amount.
 */
export function forecastYear(data, { year, method = 'seasonal', inflationPct = 3, raisePct = 0, overrides = {} }, todayIso) {
  const currentKey = monthOf(todayIso);
  const lastComplete = addMonths(currentKey, -1);
  const factor = 1 + inflationPct / 100;
  const salary = Math.round(recurringIncome(data) * (1 + raisePct / 100));
  const average = categoryAverages(data.transactions, { endMonth: lastComplete, months: { avg3: 3, avg6: 6 }[method] || 12 });
  const first = firstMonth(data.transactions, 'expense');
  const basisYear = year - 1;
  const seasonal = Array.from({ length: 12 }, (_, i) => {
    const key = `${basisYear}-${pad(i + 1)}`;
    return method === 'seasonal' && first && key >= first && key <= lastComplete
      ? spendingByCategory(data.transactions, key) : null;
  });
  const sim = simulatePayoff(data.debts, data.settings.payoff);
  const firstPayment = sim.timeline[1]?.paid ?? 0;
  const savings = sum(data.goals.filter((g) => goalSaved(g) < g.target), (g) => g.monthly);

  const months = [];
  for (let m = 1; m <= 12; m++) {
    const key = `${year}-${pad(m)}`;
    const base = seasonal[m - 1] || average.byCategory;
    const categories = {};
    for (const [id, amount] of Object.entries(base)) {
      if (amount > 0) categories[id] = Math.round(amount * factor);
    }
    for (const [id, amount] of Object.entries(overrides)) {
      if (Number.isFinite(amount)) categories[id] = amount;
    }
    const events = eventsInMonth(data, key);
    let eventIncome = 0;
    const eventSpending = {};
    for (const e of events) {
      if (e.type === 'income') eventIncome += e.amount;
      else eventSpending[e.categoryId] = (eventSpending[e.categoryId] || 0) + e.amount;
    }
    // A planned trip replaces last year's spending in that category for the month.
    Object.assign(categories, eventSpending);
    for (const id of Object.keys(categories)) if (!categories[id]) delete categories[id];
    const index = monthDiff(currentKey, key);
    const debt = index <= 0 ? firstPayment : (sim.timeline[index]?.paid ?? (sim.feasible ? 0 : firstPayment));
    const bills = sum(data.bills, (b) => billAmountInMonth(b, m));
    const spending = sum(Object.values(categories));
    const income = salary + eventIncome;
    months.push({
      key, income, salary, eventIncome, bills, debt, savings, spending, categories, events,
      fromHistory: Boolean(seasonal[m - 1]),
      leftover: income - bills - debt - savings - spending,
    });
  }

  const ids = new Set(months.flatMap((mo) => Object.keys(mo.categories)));
  const monthly = {};
  const averages = {};
  for (const id of ids) {
    monthly[id] = months.map((mo) => mo.categories[id] || 0);
    averages[id] = Math.round(sum(monthly[id]) / 12);
  }
  const totals = ['income', 'bills', 'debt', 'savings', 'spending', 'leftover']
    .reduce((acc, k) => ({ ...acc, [k]: sum(months, (mo) => mo[k]) }), {});
  const tightest = months.reduce((low, mo) => (mo.leftover < low.leftover ? mo : low), months[0]);
  return {
    year, method, inflationPct, raisePct, salary, basisYear, months, monthly, averages, totals, tightest,
    monthsFromHistory: months.filter((mo) => mo.fromHistory).length,
    averageMonths: average.months,
  };
}

// ---------- Next-month forecast ----------

export const NEXT_MONTH_BASES = {
  last: 'Last month',
  current: 'This month so far',
  avg3: '3-month average',
};
const PROJECT_FROM_DAY = 10; // "this month so far" is offered from this day of the month

/**
 * Forecasts next month from the month before it:
 *   income   - each income's paydays that land next month (early-pay dates included),
 *              plus planned extra income
 *   bills    - the bills due next month, yearly and quarterly ones in their month
 *   debt     - minimum payments on debts with a balance
 *   savings  - your goals' monthly amounts
 *   spending - each category as it was last month, or this month so far scaled up to
 *              a whole month, or a 3-month average; a planned trip replaces its
 *              category's amount
 * Without a basis it uses this month once it is well along (day 20 on), else last month.
 */
export function forecastNextMonth(data, todayIso, { basis } = {}) {
  const current = monthOf(todayIso);
  const key = addMonths(current, 1);
  const last = addMonths(current, -1);
  const day = Number(todayIso.slice(8, 10));
  const canProject = day >= PROJECT_FROM_DAY;
  if (!(basis in NEXT_MONTH_BASES) || (basis === 'current' && !canProject)) basis = day >= 20 ? 'current' : 'last';
  const scale = basis === 'current' ? daysInMonth(current) / day : 1;
  const basisKey = basis === 'current' ? current : last;
  const raw = basis === 'avg3'
    ? categoryAverages(data.transactions, { endMonth: last, months: 3 }).byCategory
    : spendingByCategory(data.transactions, basisKey);
  const before = {};
  const categories = {};
  for (const [id, amount] of Object.entries(raw)) {
    if (amount > 0) {
      before[id] = amount;
      categories[id] = Math.round(amount * scale);
    }
  }

  const events = eventsInMonth(data, key);
  let eventIncome = 0;
  const planned = {};
  for (const e of events) {
    if (e.type === 'income') eventIncome += e.amount;
    else planned[e.categoryId] = (planned[e.categoryId] || 0) + e.amount;
  }
  Object.assign(categories, planned); // a planned trip replaces that category's usual spending

  const start = `${key}-01`;
  const end = `${addMonths(key, 1)}-01`;
  const incomes = data.incomes.map((i) => {
    const paydays = hasPaySchedule(i) ? paydaysFor(i, start, end) : [];
    return { id: i.id, name: i.name, paydays, amount: hasPaySchedule(i) ? paydays.length * i.amount : toMonthly(i.amount, i.frequency) };
  }).filter((i) => i.amount > 0);
  const month = Number(key.slice(5, 7));
  const bills = data.bills.map((b) => ({ id: b.id, name: b.name, amount: billAmountInMonth(b, month), occasional: b.frequency === 'quarterly' || b.frequency === 'yearly' }))
    .filter((b) => b.amount > 0);
  const debts = data.debts.filter((d) => d.balance > 0 && d.minPayment > 0)
    .map((d) => ({ id: d.id, name: d.name, amount: Math.min(d.balance, d.minPayment) }));

  const rows = [...new Set([...Object.keys(categories), ...Object.keys(before)])].map((id) => ({
    id,
    before: before[id] || 0,
    forecast: categories[id] || 0,
    planned: id in planned,
    budget: data.budgets[id] || 0,
  })).filter((r) => r.forecast > 0 || r.before > 0)
    .sort((a, b) => b.forecast - a.forecast || b.before - a.before || a.id.localeCompare(b.id));

  const salary = sum(incomes, (i) => i.amount);
  const income = salary + eventIncome;
  const billTotal = sum(bills, (b) => b.amount);
  const debt = sum(debts, (d) => d.amount);
  const savings = savingsFor(data, key);
  const spending = sum(rows, (r) => r.forecast);
  const leftover = income - billTotal - debt - savings - spending;
  const previous = monthSummary(data, basisKey === current ? current : last, todayIso);
  return {
    key,
    basis,
    basisKey,
    lastKey: last,
    currentKey: current,
    basisMonths: basis === 'avg3' ? categoryAverages(data.transactions, { endMonth: last, months: 3 }).months : 1,
    scale,
    canProject,
    hasHistory: Object.keys(before).length > 0,
    incomes,
    salary,
    eventIncome,
    income,
    bills,
    billTotal,
    debts,
    debt,
    savings,
    spending,
    rows,
    events,
    leftover,
    perDay: Math.floor(Math.max(0, leftover) / daysInMonth(key)),
    previous: {
      key: previous.key,
      income: previous.income,
      bills: previous.bills,
      debt: previous.debt,
      savings: previous.savings,
      spending: basis === 'current' ? previous.projectedSpending : previous.spending,
      leftover: basis === 'current' ? previous.projectedLeftover : previous.leftover,
    },
  };
}

/** Planned vs actual spending per category, year to date (uses month-by-month plans when saved). */
export function planVsActual(data, plan, todayIso) {
  const currentKey = monthOf(todayIso);
  const first = `${plan.year}-01`;
  if (currentKey < first) return null;
  const last = currentKey > `${plan.year}-12` ? `${plan.year}-12` : currentKey;
  const months = monthDiff(first, last) + 1;
  const actual = {};
  for (const t of data.transactions) {
    const key = monthOf(t.date);
    if (t.type === 'expense' && key >= first && key <= last) actual[t.categoryId] = (actual[t.categoryId] || 0) + t.amount;
  }
  const plannedFor = (id) => (plan.monthly?.[id]
    ? sum(plan.monthly[id].slice(0, months))
    : (plan.categories[id] || 0) * months);
  const ids = new Set([...Object.keys(plan.categories), ...Object.keys(plan.monthly || {}), ...Object.keys(actual)]);
  const rows = [...ids].map((id) => {
    const planned = plannedFor(id);
    const spent = actual[id] || 0;
    return { id, planned, actual: spent, difference: planned - spent };
  }).sort((a, b) => b.planned - a.planned || b.actual - a.actual);
  return {
    months,
    through: last,
    inProgress: last === currentKey,
    rows,
    planned: sum(rows, (r) => r.planned),
    actual: sum(rows, (r) => r.actual),
  };
}

// ---------- Net worth, subscriptions, health check ----------

export function netWorth(data) {
  const assets = sum(data.assets, (a) => a.value);
  const debts = sum(data.debts, (d) => d.balance);
  return { assets, debts, net: assets - debts };
}

/**
 * Charges that repeat about once a month at a similar amount (in 3 of the last 4
 * months) and aren't already listed as bills - often forgotten subscriptions.
 */
export function detectRecurringCharges(data, todayIso) {
  const keys = monthsEnding(monthOf(todayIso), 4);
  const groups = new Map();
  for (const t of data.transactions) {
    if (t.type !== 'expense' || t.amount <= 0 || !t.note || !keys.includes(monthOf(t.date))) continue;
    const merchant = merchantKey(t.note);
    if (!merchant) continue;
    if (!groups.has(merchant)) groups.set(merchant, []);
    groups.get(merchant).push(t);
  }
  const billNames = data.bills.map((b) => merchantKey(b.name)).filter(Boolean);
  const out = [];
  for (const [merchant, list] of groups) {
    const months = new Set(list.map((t) => monthOf(t.date)));
    if (months.size < 3 || list.length > months.size * 1.5) continue;
    const amounts = list.map((t) => t.amount).sort((a, b) => a - b);
    if (amounts[amounts.length - 1] > amounts[0] * 1.25) continue;
    if (billNames.some((n) => merchant.includes(n) || n.includes(merchant))) continue;
    const typical = amounts[Math.floor(amounts.length / 2)];
    const latest = [...list].sort((a, b) => b.date.localeCompare(a.date))[0];
    out.push({ merchant, name: latest.note, amount: typical, yearly: typical * 12, months: months.size, categoryId: latest.categoryId, day: Number(latest.date.slice(8, 10)) });
  }
  return out.sort((a, b) => b.amount - a.amount);
}

/** A plain checklist of financial basics, each marked done or not with a short reason. */
export function healthCheck(data, todayIso) {
  const current = monthOf(todayIso);
  const recent = [1, 2, 3].map((n) => addMonths(current, -n))
    .filter((key) => data.transactions.some((t) => t.date.startsWith(key)));
  const summaries = recent.map((key) => monthSummary(data, key, todayIso));
  const income = sum(summaries, (s) => s.income);
  const kept = sum(summaries, (s) => s.leftover + s.savings);
  const essentials = essentialMonthly(data, todayIso);
  const emergency = sum(data.goals.filter((g) => g.kind === 'emergency'), goalSaved);
  const consumer = data.debts.filter((d) => d.balance > 0 && !['mortgage', 'student_loan'].includes(d.kind));
  const monthlyIncome = recurringIncome(data);
  const highRate = data.debts.filter((d) => d.balance > 0 && d.apr >= 15);
  const topCategories = Object.entries(categoryAverages(data.transactions, { endMonth: addMonths(current, -1), months: 3 }).byCategory)
    .sort((a, b) => b[1] - a[1]).slice(0, 3).map(([id]) => id);
  return [
    {
      id: 'emergency',
      label: 'Emergency fund covers 3 months of essentials',
      ok: essentials > 0 && emergency >= essentials * 3,
      detail: essentials > 0 ? `${(emergency / essentials).toFixed(1)} months covered so far.` : 'Add your bills and spending to size it.',
    },
    {
      id: 'surplus',
      label: 'Living within your means',
      ok: summaries.length > 0 && summaries.every((s) => s.leftover >= 0),
      detail: summaries.length ? `${summaries.filter((s) => s.leftover >= 0).length} of the last ${summaries.length} months ended with money left over.` : 'Track a month of spending to check.',
    },
    {
      id: 'savings',
      label: 'Saving at least 10% of income',
      ok: income > 0 && kept / income >= 0.1,
      detail: income > 0 ? `About ${Math.round((kept / income) * 100)}% kept or saved recently.` : 'Add your income to check.',
    },
    {
      id: 'high-interest',
      label: 'No high-interest debt (15% APR or more)',
      ok: highRate.length === 0,
      detail: highRate.length ? `${highRate.map((d) => d.name).join(', ')} - pay these down first.` : 'Nothing above 15% APR.',
    },
    {
      id: 'consumer-debt',
      label: 'Consumer debt payments under 20% of take-home pay',
      ok: monthlyIncome > 0 && sum(consumer, (d) => d.minPayment) / monthlyIncome < 0.2,
      detail: monthlyIncome > 0 ? `${Math.round((sum(consumer, (d) => d.minPayment) / monthlyIncome) * 100)}% of income (cards, car and personal loans).` : 'Add your income to check.',
    },
    {
      id: 'budgets',
      label: 'Budgets set for your biggest spending categories',
      ok: topCategories.length > 0 && topCategories.every((id) => data.budgets[id] > 0),
      detail: topCategories.length ? 'Based on your top 3 categories.' : 'Track some spending first.',
    },
    {
      id: 'irregular',
      label: 'Holidays and yearly costs are planned for',
      ok: data.events.length > 0,
      detail: data.events.length ? `${data.events.length} trips, holidays or extra costs planned.` : 'Add trips and holidays so they don\'t catch you off guard.',
    },
  ];
}

// ---------- Year in review ----------

export function yearReview(data, year, todayIso) {
  const currentKey = monthOf(todayIso);
  const spending = Array(12).fill(0);
  const income = Array(12).fill(0);
  const byCategory = {};
  for (const t of data.transactions) {
    if (!t.date.startsWith(`${year}-`)) continue;
    const m = Number(t.date.slice(5, 7)) - 1;
    if (t.type === 'income') income[m] += t.amount;
    else {
      spending[m] += t.amount;
      byCategory[t.categoryId] = (byCategory[t.categoryId] || 0) + t.amount;
    }
  }
  const first = firstMonth(data.transactions);
  const last = `${year}-12` < currentKey ? `${year}-12` : currentKey;
  const start = first && first > `${year}-01` ? first : `${year}-01`;
  const monthsCounted = first && start <= last ? monthDiff(start, last) + 1 : 0;
  const total = sum(spending);
  let peak = -1;
  spending.forEach((v, i) => { if (v > 0 && (peak < 0 || v > spending[peak])) peak = i; });
  return {
    year,
    spending,
    income,
    total,
    monthsCounted,
    monthlyAverage: monthsCounted ? Math.round(total / monthsCounted) : 0,
    peakMonth: peak >= 0 ? `${year}-${pad(peak + 1)}` : null,
    byCategory,
  };
}

// ---------- Insights ----------

/** Plain-language observations about the month, most important first. */
export function insights(data, todayIso, { money, date = (iso) => iso }) {
  const out = [];
  const key = monthOf(todayIso);
  const s = monthSummary(data, key, todayIso);
  const name = Object.fromEntries(data.categories.map((c) => [c.id, c.name]));

  if (s.income === 0 && (data.bills.length || data.transactions.length)) {
    out.push({ level: 'info', title: 'Add your income', detail: 'Add your take-home pay under Bills & income to see what you have left each month.' });
  }
  if (s.income > 0 && s.leftover < 0) {
    out.push({
      level: 'danger',
      title: `You're ${money(-s.leftover)} over for this month`,
      detail: 'Bills, debt payments, savings and spending add up to more than your income. Look for spending you can pause.',
    });
  } else if (s.income > 0 && s.hasProjection && s.projectedLeftover < 0) {
    out.push({
      level: 'warning',
      title: `At this pace you'll overspend by ${money(-s.projectedLeftover)}`,
      detail: `Try to keep spending under ${money(s.safePerDay)} a day for the rest of the month.`,
    });
  }

  for (const d of data.debts) {
    if (d.balance > 0 && d.apr > 0 && d.minPayment <= monthlyInterest(d)) {
      out.push({
        level: 'danger',
        title: `${d.name}: the minimum doesn't cover interest`,
        detail: `About ${money(monthlyInterest(d))} of interest is added each month, so paying ${money(d.minPayment)} won't shrink the balance.`,
      });
    }
  }

  const rows = budgetRows(data, key, todayIso).filter((r) => r.budget > 0 && r.left < 0)
    .sort((a, b) => a.left - b.left);
  for (const r of rows.slice(0, 3)) {
    out.push({ level: 'warning', title: `${r.category.name} is ${money(-r.left)} over budget`, detail: `Spent ${money(r.spent)} of ${money(r.available)} this month${r.carried ? ', including what carried over' : ''}.` });
  }

  if (s.hasProjection) {
    const avg = categoryAverages(data.transactions, { endMonth: addMonths(key, -1), months: 3 });
    if (avg.months >= 2) {
      const pace = s.daysInMonth / s.dayOfMonth;
      const spent = spendingByCategory(data.transactions, key);
      const trending = Object.entries(spent)
        .map(([id, amount]) => ({ id, projected: Math.round(amount * pace), avg: avg.byCategory[id] || 0 }))
        // Ignore small swings: the extra must be at least 3% of a typical month's spending.
        .filter((r) => r.avg > 0 && r.projected > r.avg * 1.3 && r.projected - r.avg > avg.total * 0.03)
        .sort((a, b) => (b.projected - b.avg) - (a.projected - a.avg));
      for (const r of trending.slice(0, 2)) {
        out.push({
          level: 'info',
          title: `${name[r.id] || 'Other'} is running ${Math.round((r.projected / r.avg - 1) * 100)}% above normal`,
          detail: `On pace for about ${money(r.projected)} this month vs. your ${money(r.avg)} average.`,
        });
      }
    }
  }

  const overdue = upcomingPayments(data, todayIso, 4).filter((p) => p.overdue);
  for (const p of overdue.slice(0, 2)) {
    out.push({ level: 'warning', title: `${p.name} may be overdue`, detail: `It was due ${date(p.date)} and isn't marked paid.` });
  }

  const highApr = data.debts.filter((d) => d.balance > 0 && d.apr >= 20).sort((a, b) => b.apr - a.apr)[0];
  if (highApr) {
    out.push({
      level: 'info',
      title: `${highApr.name} has a high rate (${highApr.apr}% APR)`,
      detail: 'Extra payments here save the most interest. A lower-rate balance transfer or asking your lender for a lower rate may also help.',
    });
  }

  const essentials = essentialMonthly(data, todayIso);
  const emergency = data.goals.filter((g) => g.kind === 'emergency');
  const emergencySaved = sum(emergency, goalSaved);
  if (essentials > 0 && emergencySaved < essentials) {
    out.push({
      level: 'info',
      title: emergency.length ? 'Keep building your emergency fund' : 'Start an emergency fund',
      detail: `One month of essentials is about ${money(essentials)}. Most guidance suggests 3-6 months; a small starter fund helps you avoid new debt when surprises hit.`,
    });
  }

  if (s.income > 0 && s.isCurrent && s.dayOfMonth >= 20) {
    const rate = (s.income - s.bills - s.debt - s.spending) / s.income;
    if (rate >= 0.2) out.push({ level: 'good', title: `You're on track to keep ${Math.round(rate * 100)}% of your income`, detail: 'Nice work. Consider putting the extra toward a goal or a high-interest debt.' });
  }

  if (s.income > 0 && s.bills / s.income > 0.5) {
    out.push({ level: 'warning', title: 'Fixed bills take more than half your income', detail: `Bills are ${Math.round((s.bills / s.income) * 100)}% of income. Housing, car and subscription costs are the usual places to look.` });
  }

  return out;
}

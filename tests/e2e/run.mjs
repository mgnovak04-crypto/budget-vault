// Click-through test: drives the real app in Chromium, the way a person would,
// against the local demo server (dev/server.rb), on a computer and on a phone:
//   sign up and create a vault, add pay with a payday, bills and a card debt,
//   quick-add spending, import a bank statement (bill, debt payment, spending,
//   transfer, salary), undo, lock and unlock, then sign in on a phone, add from the
//   + button, and see that change reach the computer.
// Every page is visited on both, and any script error fails the run.
//
//   npm run e2e        (needs Ruby with webrick, and Playwright with Chromium)
//
// Screenshots of each stage land in tests/e2e/output/ (not committed).

import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const OUT = fileURLToPath(new URL('./output/', import.meta.url));
const PORT = Number(process.env.E2E_PORT || 8797);
const BASE = `http://localhost:${PORT}`;
const EMAIL = 'e2e@example.com';
const PASSWORD = 'correct horse battery staple 42';
// Monday 14 December 2026: payday (the 15th) is tomorrow, and 15 November was a
// Sunday, so November's pay came on Friday the 13th.
const NOW = new Date('2026-12-14T12:00:00+01:00');
const ROUTES = ['dashboard', 'transactions', 'recurring', 'budgets', 'debts', 'payoff', 'goals', 'events', 'nextmonth', 'plan', 'reports', 'networth', 'settings'];

const problems = [];
let current = 'starting';

function fail(message) {
  throw new Error(message);
}
const clean = (text) => String(text ?? '').replace(/[\u00a0\u202f]/g, ' ').replace(/\s+/g, ' ').trim();

async function step(name, fn) {
  current = name;
  const started = Date.now();
  await fn();
  console.log(`✓ ${name} (${Date.now() - started} ms)`);
}

// ---------- The local server ----------

async function startServer(dbFile) {
  // Another server on the port would answer instead of ours, with its own sign-in limits.
  const taken = await fetch(BASE).then(() => true, () => false);
  if (taken) fail(`Something is already running on port ${PORT}. Stop it, or run with E2E_PORT set to a free port.`);
  const server = spawn('ruby', ['dev/server.rb', '--reset'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), MOCK_DB: dbFile },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 100; i += 1) {
    try {
      if ((await fetch(BASE)).ok) return server;
    } catch { /* not up yet */ }
    if (server.exitCode !== null) break;
    await new Promise((resolve) => { setTimeout(resolve, 150); });
  }
  server.kill();
  fail(`The local server didn't start:\n${log}`);
}

// ---------- Browser helpers ----------

async function newDevice(browser, name, options = {}) {
  const context = await browser.newContext({ locale: 'nb-NO', timezoneId: 'Europe/Oslo', ...options });
  // Starts at NOW and runs on from there, so the app's timers (sync checks) still work.
  await context.clock.install({ time: NOW });
  const page = await context.newPage();
  page.on('pageerror', (e) => problems.push(`${name}, ${current}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`${name}, ${current}: console: ${m.text()}`); });
  page.on('dialog', (d) => d.dismiss()); // a native "Leave site?" would hang the run
  return { context, page, name };
}

const openDialog = (page) => page.locator('dialog[open]').last();

/** The input or select of a labelled field in the open dialog, by its exact label. */
function field(page, label) {
  return openDialog(page).locator('label.field')
    .filter({ has: page.locator('.field-label', { hasText: new RegExp(`^${label.replace(/[()]/g, '\\$&')}$`) }) })
    .locator('input, select').first();
}

async function submitDialog(page, label) {
  await openDialog(page).getByRole('button', { name: label, exact: true }).click();
  await page.locator('dialog[open]').waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
}

async function go(page, route) {
  await page.evaluate((r) => { location.hash = `#/${r}`; }, route);
  await page.locator('main.page').waitFor();
  await page.waitForTimeout(80);
}

async function expectText(locator, pattern, what) {
  // Amounts are written with non-breaking spaces ("12 000,00 kr"): any space matches.
  const re = new RegExp(pattern.source.replace(/ /g, '\\s'), pattern.flags);
  try {
    await locator.filter({ hasText: re }).first().waitFor({ timeout: 8000 });
  } catch {
    fail(`${what}: expected ${pattern}, page shows: ${clean(await locator.first().textContent().catch(() => '(nothing)')).slice(0, 400)}`);
  }
}

/** A money amount shown on the page, in whole kroner ("19 053 kr" -> 19053). */
async function krIn(locator) {
  const text = clean(await locator.textContent());
  return Number(text.replace(/,\d\d/, '').replace(/[^\d-]/g, ''));
}

async function lastToast(page) {
  const toast = page.locator('.toast').last();
  await toast.waitFor({ timeout: 5000 });
  return clean(await toast.textContent());
}

async function signIn(page) {
  await page.goto(BASE);
  await page.fill('input[type=email]', EMAIL);
  await page.click('button:has-text("Email me a sign-in link")');
  const notice = page.locator('text=/Your code is \\d+/');
  await notice.waitFor();
  const code = (await notice.textContent()).match(/(\d{6})/)[1];
  await page.fill('input[name=code]', code);
  await page.click('button:has-text("Continue with code")');
}

async function unlock(page) {
  await page.fill('input[name=password]', PASSWORD);
  await page.click('button:has-text("Unlock")');
  await page.locator('.shell').waitFor({ timeout: 30000 });
}

async function visitEveryPage(device) {
  for (const route of ROUTES) {
    await go(device.page, route);
    const broken = await device.page.locator('text=This page hit a problem').count();
    if (broken) fail(`${device.name}: the ${route} page hit a problem: ${clean(await device.page.locator('main.page').textContent()).slice(0, 300)}`);
    const overflow = await device.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (overflow > 1) fail(`${device.name}: the ${route} page scrolls sideways by ${overflow}px`);
  }
}

// ---------- The run ----------

const STATEMENT = [
  'Dato;Forklaring;Beløp',
  '30.11.2026;HUSLEIE OSLO EIENDOM;-12000,00',
  '01.12.2026;REMA 1000 GRUNERLOKKA;-345,50',
  '10.12.2026;VISA BETALING;-1500,00',
  '12.12.2026;Overføring egne kontoer;-2000,00',
  '13.11.2026;LØNN ACME AS;32000,00',
  '',
].join('\r\n');

async function main() {
  await mkdir(OUT, { recursive: true });
  const temp = await mkdtemp(join(tmpdir(), 'budget-vault-e2e-'));
  const server = await startServer(join(temp, 'mock-db.json'));
  const browser = await chromium.launch();
  let computer;
  let phone;
  try {
    computer = await newDevice(browser, 'computer', { viewport: { width: 1280, height: 900 } });
    const { page } = computer;

    await step('sign up and create an encrypted vault', async () => {
      await signIn(page);
      await page.fill('input[name=new-password]', PASSWORD);
      await page.fill('input[name=confirm-password]', PASSWORD);
      await page.check('text=I understand that if I forget');
      await page.click('button:has-text("Create my encrypted vault")');
      await page.check('text=I saved my recovery key');
      await page.click('button:has-text("Continue")');
      await page.locator('.shell').waitFor();
      const currency = await page.locator('select[aria-label=Currency]').inputValue();
      if (currency !== 'NOK') fail(`a Norwegian browser should start in kroner, got ${currency}`);
    });

    await step('add pay with a payday, bills and a card debt', async () => {
      await go(page, 'recurring');
      await page.click('button:has-text("Add income")');
      await field(page, 'Name').fill('Salary');
      await field(page, 'Take-home amount').fill('32000');
      await field(page, 'How often').selectOption('monthly');
      await field(page, 'Payday').selectOption('15');
      await expectText(openDialog(page).locator('.field-hint'), /Next payday: Tue 15 Dec/, 'income dialog');
      await submitDialog(page, 'Add income');
      await expectText(page.locator('table'), /Tue 15 Dec/, 'income table');
      for (const [name, amount, day, category] of [['Rent', '12000', '1', 'housing'], ['Fjordkraft', '1500', '20', 'utilities']]) {
        await page.click('button:has-text("Add bill")');
        await field(page, 'Name').fill(name);
        await field(page, 'Amount').fill(amount);
        await field(page, 'Due day').selectOption(day);
        await field(page, 'Category').selectOption(category);
        await submitDialog(page, 'Add bill');
      }
      await go(page, 'debts');
      await page.click('button:has-text("Add debt")');
      await field(page, 'Name').fill('Visa card');
      await field(page, 'Current balance').fill('20000');
      await field(page, 'Interest rate (APR %)').fill('22.9');
      await field(page, 'Minimum monthly payment').fill('1500');
      await field(page, 'Payment due day').selectOption('10');
      await submitDialog(page, 'Add debt');
      await go(page, 'dashboard');
      await expectText(page.locator('.payday'), /Until payday · Tue 15 Dec/, 'dashboard');
    });

    await step('quick add with the keyboard guesses the category', async () => {
      await page.keyboard.press('n');
      await openDialog(page).waitFor();
      await page.fill('input[aria-label=Amount]', '89');
      await page.fill('input[name=note]', 'Espresso House');
      const category = await page.locator('select[name=category]').inputValue();
      if (category !== 'dining') fail(`"Espresso House" should be guessed as dining out, got ${category}`);
      await submitDialog(page, 'Add');
      const toast = await lastToast(page);
      if (!/Added 89,00 kr · Dining out/.test(toast)) fail(`toast after adding: ${toast}`);
      // Typing a bill's name points to marking it paid instead.
      await page.keyboard.press('n');
      await page.fill('input[name=note]', 'Fjordkraft');
      await expectText(openDialog(page).locator('.callout'), /Paying Fjordkraft\?/, 'quick add hint');
      await openDialog(page).getByRole('button', { name: 'Cancel', exact: true }).click();
    });

    await step('import a bank statement: bill, debt payment, spending, transfer and salary', async () => {
      const file = join(temp, 'statement.csv');
      await writeFile(file, STATEMENT, 'latin1');
      await go(page, 'transactions');
      const chooser = page.waitForEvent('filechooser');
      await page.click('button:has-text("Import CSV")');
      await (await chooser).setFiles(file);
      await openDialog(page).getByRole('button', { name: 'Review transactions' }).click();
      await expectText(openDialog(page).locator('.import-summary'), /1 purchase, 1 bill paid, 1 debt payment, 1 payday · 1 skipped/, 'import summary');
      await expectText(openDialog(page).locator('tr', { hasText: 'LØNN' }), /Salary pay arrived/, 'salary row records the payday');
      await expectText(openDialog(page).locator('tr', { hasText: 'HUSLEIE' }), /Marks Rent paid for December 2026/, 'rent row');
      await page.screenshot({ path: join(OUT, 'import-review.png') });
      await openDialog(page).getByRole('button', { name: 'Import 4 rows' }).click();
      const toast = await lastToast(page);
      if (!/Imported: 1 purchase, 1 bill paid, 1 debt payment, 1 payday/.test(toast)) fail(`toast after import: ${toast}`);
      // Rent paid on 30 November (for December) is listed under November: across all months.
      await page.selectOption('select[aria-label="Which months"]', 'all');
      const list = page.locator('.tx-group');
      await expectText(list, /30 Nov.*Rent.*Bill.*12 000,00 kr/, 'rent paid in the list');
      await expectText(list, /Visa card.*Debt payment.*1 500,00 kr/, 'card payment in the list');
      await expectText(list, /REMA 1000 GRUNERLOKKA.*Groceries/, 'spending in the list');
      await page.selectOption('select[aria-label="Which months"]', 'month');
      await go(page, 'debts');
      await expectText(page.locator('.debt-card'), /18 500,00 kr/, 'card balance after the payment');
      await page.screenshot({ path: join(OUT, 'computer-debts.png'), fullPage: true });
    });

    await step('pay next month\'s rent ahead: logged today, for January', async () => {
      await go(page, 'transactions');
      const soon = page.locator('section.card', { hasText: 'To pay soon' });
      await expectText(soon.locator('.list-item', { hasText: 'Rent' }), /for January 2027/, 'rent ahead in "To pay soon"');
      await soon.getByRole('button', { name: 'Rent paid' }).click();
      const toast = await lastToast(page);
      if (!/Rent marked paid for January 2027/.test(toast)) fail(`toast after paying ahead: ${toast}`);
      const today = page.locator('.tx-group', { has: page.locator('.tx-day', { hasText: /14 Dec/i }) });
      await expectText(today, /Rent.*Bill.*12 000,00 kr/, 'rent paid today');
    });

    await step('the import learned the rent\'s bank text; bills go to the calendar', async () => {
      await go(page, 'recurring');
      await page.locator('tr', { hasText: 'Rent' }).first().click();
      await expectText(openDialog(page).locator('.learned'), /husleie oslo eiendom/, 'learned bank text on the rent bill');
      await openDialog(page).getByRole('button', { name: 'Cancel', exact: true }).click();
      const download = page.waitForEvent('download');
      await page.click('button:has-text("Add to calendar")');
      const file = await (await download).path();
      const text = await (await import('node:fs/promises')).readFile(file, 'utf8');
      if (!/^BEGIN:VCALENDAR/.test(text) || !/SUMMARY:Rent due · 12 000 kr/.test(clean(text)) || !/SUMMARY:Payday: Salary/.test(text)) {
        fail(`calendar file: ${text.slice(0, 300)}`);
      }
    });

    await step('delete a transaction, then undo', async () => {
      await go(page, 'transactions');
      await page.locator('.tx-row', { hasText: 'Espresso House' }).click();
      await openDialog(page).getByRole('button', { name: 'Delete' }).click();
      if (await page.locator('.tx-row', { hasText: 'Espresso House' }).count()) fail('the deleted row is still listed');
      await page.locator('.toast', { hasText: 'Transaction deleted' }).getByRole('button', { name: 'Undo' }).click();
      await page.locator('.tx-row', { hasText: 'Espresso House' }).waitFor({ timeout: 5000 });
      await page.selectOption('select[aria-label=Show]', 'bill');
      await expectText(page.locator('.tx-count'), /^1 entry/, 'bills filter');
      await page.selectOption('select[aria-label=Show]', '');
      await page.screenshot({ path: join(OUT, 'computer-transactions.png'), fullPage: true });
    });

    await step('set a budget: the page updates in place', async () => {
      await go(page, 'budgets');
      const input = page.locator('input[aria-label="Monthly budget for Groceries"]');
      await input.fill('4000');
      await input.press('Tab');
      await expectText(page.locator('.stat', { hasText: 'Budgeted' }), /4 000,00 kr/, 'budgeted total');
      await expectText(page.locator('tr', { hasText: 'Groceries' }), /3 654,50 kr/, 'groceries left this month');
      const focused = await page.evaluate(() => document.activeElement?.getAttribute('aria-label') || '');
      if (!/Monthly budget for/.test(focused)) fail(`tabbing should move to the next budget, focus is on "${focused}"`);
    });

    await step('carry over what is left of a budget into next month', async () => {
      await go(page, 'budgets');
      await page.locator('input[aria-label="Carry over what\'s left of Groceries each month"]').check();
      const toast = await lastToast(page);
      if (!/What's left of Groceries at the end of December 2026 carries over/.test(toast)) fail(`toast after carry-over: ${toast}`);
      await page.click('button[aria-label="Next month"]');
      await expectText(page.locator('tr', { hasText: 'Groceries' }), /7 654,50 kr.*incl\. 3 654,50 kr carried over/, 'January with December\'s leftover');
      await page.click('button[aria-label="Previous month"]');
      await expectText(page.locator('tr', { hasText: 'Groceries' }), /3 654,50 kr/, 'December unchanged');
    });

    await step('split one purchase across two categories', async () => {
      await go(page, 'transactions');
      await page.keyboard.press('n');
      await openDialog(page).waitFor();
      await page.fill('input[aria-label=Amount]', '600');
      await page.fill('input[name=note]', 'Clas Ohlson');
      await page.selectOption('select[name=category]', 'shopping');
      await openDialog(page).getByRole('button', { name: 'Split across categories' }).click();
      await page.selectOption('select[aria-label="Category 2"]', 'personal');
      await page.fill('input[aria-label="Amount 2"]', '150');
      await expectText(openDialog(page).locator('.split-rest'), /450,00 kr/, 'the rest for the first category');
      await submitDialog(page, 'Add');
      const toast = await lastToast(page);
      if (!/Added 600,00 kr split across 2 categories/.test(toast)) fail(`toast after splitting: ${toast}`);
      await expectText(page.locator('.tx-row', { hasText: 'Clas Ohlson' }), /Shopping.*Split.*450,00 kr/, 'first part');
      await expectText(page.locator('.tx-row', { hasText: 'Clas Ohlson' }), /Personal care.*Split.*150,00 kr/, 'second part');
      // Opening either part edits the whole purchase.
      await page.locator('.tx-row', { hasText: '150,00' }).click();
      const total = await page.locator('input[aria-label=Amount]').inputValue();
      if (!/^600/.test(total)) fail(`editing a split part should show the whole 600, got ${total}`);
      await openDialog(page).getByRole('button', { name: 'Cancel', exact: true }).click();
    });

    await step('income types and a new category, added from the dialog', async () => {
      await go(page, 'transactions');
      await page.keyboard.press('n');
      await openDialog(page).waitFor();
      await openDialog(page).locator('.segmented label', { hasText: 'Income' }).click();
      await page.fill('input[aria-label=Amount]', '250');
      await page.fill('input[name=note]', 'Pizza money from Kari');
      await openDialog(page).getByRole('button', { name: 'Vipps', exact: true }).click();
      await submitDialog(page, 'Add');
      await expectText(page.locator('.tx-row', { hasText: 'Pizza money' }), /Vipps.*\+250,00 kr/, 'income shows its type');
      // A new income type, made without leaving the dialog.
      await page.keyboard.press('n');
      await openDialog(page).waitFor();
      await openDialog(page).locator('.segmented label', { hasText: 'Income' }).click();
      await page.fill('input[aria-label=Amount]', '1000');
      await openDialog(page).locator('[aria-label="Income type"] .chip-new').click();
      await page.fill('input[aria-label="New income type"]', 'Christmas money');
      await page.keyboard.press('Enter');
      await expectText(openDialog(page).locator('[aria-label="Income type"] .chip.active'), /Christmas money/, 'the new type is picked');
      await submitDialog(page, 'Add');
      // A new spending category, the same way.
      await page.keyboard.press('n');
      await openDialog(page).waitFor();
      await page.fill('input[aria-label=Amount]', '320');
      await page.fill('input[name=note]', 'Fishing lures');
      await openDialog(page).locator('[aria-label="Common categories"] .chip-new').click();
      await page.fill('input[aria-label="New category name"]', 'Fishing');
      await page.keyboard.press('Enter');
      if (await page.locator('select[name=category]').inputValue() !== 'fishing') fail('the new category should be picked');
      await submitDialog(page, 'Add');
      await expectText(page.locator('.tx-row', { hasText: 'Fishing lures' }), /Fishing.*320,00 kr/, 'purchase in the new category');
    });

    await step('the month\'s breakdown: pie by category, then by income type', async () => {
      await go(page, 'transactions');
      const chart = page.locator('.tx-page > .tx-chart');
      await expectText(chart.locator('h2'), /Where your money went/, 'chart title');
      const slices = await chart.locator('.pie-slice').count();
      if (slices < 3) fail(`expected several slices, got ${slices}`);
      await expectText(chart.locator('.pie-legend'), /Fishing.*320 kr/, 'the new category in the legend');
      // Purchases only at first; with bills, rent joins as Housing.
      if (/Housing/.test(await chart.locator('.pie-legend').innerText())) fail('bills should be left out at first');
      await chart.getByLabel('Include bills').check();
      await expectText(chart.locator('.pie-legend'), /Housing.*12 000 kr/, 'rent counted with bills');
      await page.screenshot({ path: join(OUT, 'computer-breakdown.png') });
      await chart.getByLabel('Include bills').uncheck();
      // Money in: by income type.
      await chart.locator('.segmented label', { hasText: 'Money in' }).click();
      await expectText(chart.locator('h2'), /Where your money came from/, 'income title');
      await expectText(chart.locator('.pie-legend'), /Christmas money.*1 000 kr.*Vipps.*250 kr/, 'income by type, biggest first');
      // A name in the legend lists just those entries.
      await chart.locator('.pie-legend').getByRole('button', { name: 'Vipps' }).click();
      await expectText(page.locator('.tx-list .tx-count'), /^1 entry/, 'only the Vipps entry is listed');
      await chart.locator('.segmented label', { hasText: 'Money out' }).click();
      await page.selectOption('select[aria-label="Filter by category"]', '');
      await page.selectOption('select[aria-label="Show"]', '');
    });

    await step('pay comes a day early: the pay period starts that day', async () => {
      await go(page, 'dashboard');
      // Monday 14 December, payday Tuesday the 15th: "Pay arrived" is offered.
      await page.locator('.payday').screenshot({ path: join(OUT, 'computer-pay-arrived.png') });
      await page.locator('.payday-early').getByRole('button', { name: 'Pay arrived' }).click();
      await openDialog(page).waitFor();
      if (await page.locator('input[aria-label="Day the pay arrived"]').inputValue() !== '2026-12-14') fail('should default to today');
      await submitDialog(page, 'Pay arrived');
      await expectText(page.locator('.payday-head'), /Until payday · Fri 15 Jan/, 'counts down to January');
      await page.locator('.payday-math > summary').click();
      await expectText(page.locator('.payday-math'), /Pay since 14 Dec.*32 000,00 kr/, 'the pay counted from the 14th');
      if (await page.locator('.payday-early').count()) fail('"Pay arrived" should go once recorded');
    });

    await step('a new job paid on the 20th: change payday, the switch month is one period', async () => {
      await go(page, 'dashboard');
      await page.locator('.payday-math').getByRole('button', { name: /Change payday/ }).click();
      await openDialog(page).waitFor();
      await field(page, 'New payday').selectOption('20');
      await field(page, 'First pay on the new day').selectOption('2027-01-20');
      await field(page, 'Last pay on the old day').selectOption('2026-12-14');
      await expectText(openDialog(page).locator('.field-hint').last(), /14 Dec to 20 Jan, then the 20th to the 20th/, 'preview');
      await submitDialog(page, 'Change payday');
      await expectText(page.locator('.payday-head'), /Until payday · Wed 20 Jan/, 'one longer period to the new payday');
      await go(page, 'recurring');
      await expectText(page.locator('table'), /Wed 20 Jan/, 'next payday in Bills & income');
    });

    await step('choose your own debt payoff order', async () => {
      await go(page, 'debts');
      await page.click('button:has-text("Add debt")');
      await field(page, 'Name').fill('Loan from Mum');
      await field(page, 'Current balance').fill('5000');
      await field(page, 'Interest rate (APR %)').fill('0');
      await field(page, 'Minimum monthly payment').fill('500');
      await submitDialog(page, 'Add debt');
      await go(page, 'payoff');
      await page.locator('.segmented label', { hasText: 'My order' }).click();
      const order = page.locator('section.card', { hasText: 'Payoff order' }).locator('.order-list li');
      await expectText(order.first(), /Visa card/, 'your order starts from avalanche');
      await page.click('button[aria-label="Move Loan from Mum up"]');
      await expectText(order.first(), /Loan from Mum/, 'moved to the top');
      await expectText(page.locator('table'), /Your own order/, 'compared with the others');
    });

    await step('lock and unlock: everything decrypts again', async () => {
      await page.waitForFunction(() => /Saved/.test(document.querySelector('.save-status')?.textContent || ''), null, { timeout: 15000 });
      await page.click('button:has-text("Lock now")');
      await unlock(page);
      await go(page, 'transactions');
      await expectText(page.locator('.tx-group'), /Espresso House/, 'after unlocking');
    });

    phone = await newDevice(browser, 'phone', { ...devices['iPhone 13'], locale: 'nb-NO', timezoneId: 'Europe/Oslo' });
    await step('sign in on a phone and add from the + button', async () => {
      const p = phone.page;
      await signIn(p);
      await unlock(p);
      await expectText(p.locator('.payday'), /Until payday · Wed 20 Jan/, 'phone dashboard (the payday change synced)');
      await p.screenshot({ path: join(OUT, 'phone-dashboard.png'), fullPage: true });
      await p.locator('.fab').click();
      await openDialog(p).waitFor();
      await p.fill('input[aria-label=Amount]', '250');
      await openDialog(p).locator('.chip-pick', { hasText: 'REMA 1000' }).click();
      const category = await p.locator('select[name=category]').inputValue();
      if (category !== 'groceries') fail(`the REMA suggestion should pick groceries, got ${category}`);
      await p.screenshot({ path: join(OUT, 'phone-quick-add.png') });
      await submitDialog(p, 'Add');
      await p.waitForFunction(() => /Saved/.test(document.querySelector('.save-status')?.textContent || ''), null, { timeout: 15000 });
    });

    await step('the phone\'s purchase reaches the computer', async () => {
      await go(page, 'transactions');
      const deadline = Date.now() + 20000;
      while (!(await page.locator('.tx-row', { hasText: '250,00' }).count())) {
        if (Date.now() > deadline) fail('the purchase from the phone never showed up on the computer');
        await page.evaluate(() => window.dispatchEvent(new Event('focus'))); // as when switching back to the app
        await page.waitForTimeout(700);
      }
    });

    await step('every page opens on both, without sideways scrolling', async () => {
      await visitEveryPage(computer);
      await visitEveryPage(phone);
      await go(phone.page, 'transactions');
      // On a phone the list comes first; the month's totals fold into one line.
      const p = phone.page;
      if (await p.locator('.tx-glance').isVisible()) fail('the four total cards should be folded away on a phone');
      await p.locator('.tx-glance-line > summary').waitFor();
      const listTop = await p.locator('.tx-list').evaluate((el) => el.getBoundingClientRect().top);
      if (listTop > 400) fail(`the list should start near the top on a phone, it starts at ${Math.round(listTop)}px`);
      // The month's breakdown opens from the folded totals line.
      await p.locator('.tx-glance-line > summary').click();
      await p.locator('.tx-chart-phone .pie-slice').first().waitFor();
      await p.locator('.tx-chart-phone').scrollIntoViewIfNeeded();
      await p.screenshot({ path: join(OUT, 'phone-breakdown.png') });
      await p.locator('.tx-glance-line > summary').click();
      await p.screenshot({ path: join(OUT, 'phone-transactions.png'), fullPage: true });
      await go(p, 'budgets');
      await p.screenshot({ path: join(OUT, 'phone-budgets.png'), fullPage: true });
      // It fits a smaller phone too, so fonts that run a little wider don't tip it over.
      for (const width of [390, 360]) {
        await p.setViewportSize({ width, height: 844 });
        const [scrollW, clientW] = await p.evaluate(() => { const w = document.querySelector('.budgets-table').closest('.table-wrap'); return [w.scrollWidth, w.clientWidth]; });
        if (scrollW > clientW + 1) fail(`the budgets table should fit a ${width}px phone without scrolling, it is ${scrollW - clientW}px too wide`);
      }
      await p.setViewportSize({ width: 390, height: 664 });
      await expectText(p.locator('tr', { hasText: 'Groceries' }), /Carry over.*3 404,50 kr/, 'carry-over and what is left on a phone');
      await go(p, 'payoff');
      await p.screenshot({ path: join(OUT, 'phone-payoff.png'), fullPage: true });
      await go(p, 'transactions');
      await p.locator('.fab').click();
      await openDialog(p).getByRole('button', { name: 'Split across categories' }).click();
      await p.screenshot({ path: join(OUT, 'phone-split.png') });
      await openDialog(p).getByRole('button', { name: 'Cancel', exact: true }).click();
    });

    await step('next month\'s forecast: from last month, or this month so far', async () => {
      await go(page, 'nextmonth');
      await expectText(page.locator('h2').first(), /Forecast for January 2027/, 'heading');
      await expectText(page.locator('.callout', { hasText: 'No spending recorded' }), /No spending recorded for November/, 'nothing was spent in November');
      await page.getByLabel('Base spending on').selectOption('current');
      const coming = page.locator('section.card', { hasText: 'Coming in' }).last();
      await expectText(coming, /Paid Wed 20 Jan/, 'the new payday');
      await expectText(page.locator('section.card', { hasText: 'Bills, debt & savings' }).last(), /Minimum payment/, 'the card debt');
      const goingOut = page.locator('section.card', { has: page.locator('h2', { hasText: /^Going out$/ }) });
      await expectText(goingOut, /Bills.*Debt payments.*Day-to-day spending.*Total going out.*Left over/s, 'going out under coming in');
      const payOut = page.locator('section.card', { hasText: 'Bills, debt & savings' }).last();
      await expectText(payOut, /Total bills.*Total debt payments.*To pay out in January/s, 'subtotals and a total');
      const spending = page.locator('section.card', { hasText: 'Day-to-day spending by category' });
      await expectText(spending.locator('thead'), /Dec so far/, 'this month so far, scaled up');
      await expectText(spending.locator('tfoot'), /Total/, 'categories are listed');
      await page.screenshot({ path: join(OUT, 'computer-next-month.png'), fullPage: true });
      await spending.getByRole('button', { name: 'Use as my monthly budgets' }).click();
      await page.getByRole('button', { name: 'Set budgets' }).click();
      await expectText(page.locator('.toast').last(), /Budgets set from January/, 'budgets saved');
      await go(page, 'dashboard');
      await expectText(page.locator('section.card', { hasText: 'January forecast' }), /Left over/, 'dashboard card');
    });

    await step('the forecast follows changes made on other pages and on the phone', async () => {
      const goingOutCard = () => page.locator('section.card', { has: page.locator('h2', { hasText: /^Going out$/ }) });
      const row = (name) => goingOutCard().locator('li', { has: page.locator('span.strong', { hasText: new RegExp(`^${name}$`) }) }).locator('.num');
      const read = async () => ({
        bills: await krIn(row('Bills')),
        debt: await krIn(row('Debt payments')),
        savings: (await row('Savings').count()) ? await krIn(row('Savings')) : 0,
        spending: await krIn(row('Day-to-day spending')),
        total: await krIn(goingOutCard().locator('li', { hasText: 'Total going out' }).locator('.num')),
      });
      const consistent = (v, what) => {
        if (v.total !== v.bills + v.debt + v.savings + v.spending) fail(`${what}: Going out total ${v.total} isn't the sum of its lines ${JSON.stringify(v)}`);
      };
      await go(page, 'nextmonth');
      const before = await read();
      consistent(before, 'at the start');

      await go(page, 'recurring');
      await page.click('button:has-text("Add bill")');
      await field(page, 'Name').fill('Gym');
      await field(page, 'Amount').fill('400');
      await field(page, 'Due day').selectOption('5');
      await submitDialog(page, 'Add bill');
      await go(page, 'debts');
      await page.click('button:has-text("Add debt")');
      await field(page, 'Name').fill('Phone');
      await field(page, 'Current balance').fill('3000');
      await field(page, 'Interest rate (APR %)').fill('0');
      await field(page, 'Minimum monthly payment').fill('300');
      await submitDialog(page, 'Add debt');
      await go(page, 'goals');
      await page.click('button:has-text("New goal")');
      await field(page, 'Name').fill('Summer');
      await field(page, 'Target amount').fill('10000');
      await field(page, 'Plan to save per month').fill('1000');
      await submitDialog(page, 'Create goal');

      await go(page, 'nextmonth');
      const after = await read();
      consistent(after, 'after the changes');
      if (after.bills !== before.bills + 400) fail(`a new 400 kr bill should add 400 to Bills: ${before.bills} -> ${after.bills}`);
      if (after.debt !== before.debt + 300) fail(`a new debt's 300 kr minimum should add 300: ${before.debt} -> ${after.debt}`);
      if (after.savings !== before.savings + 1000) fail(`a new goal's 1 000 kr a month should add 1 000: ${before.savings} -> ${after.savings}`);
      await expectText(page.locator('section.card', { hasText: 'Bills, debt & savings' }).last(), /Gym.*Phone.*To pay out in January/s, 'the itemised list too');

      // A purchase on the phone shows up while the forecast is open on the computer.
      const p = phone.page;
      await go(p, 'dashboard');
      await p.locator('.fab').click();
      await openDialog(p).waitFor();
      await p.fill('input[aria-label=Amount]', '1000');
      await openDialog(p).locator('.chip-pick', { hasText: 'REMA 1000' }).click();
      await submitDialog(p, 'Add');
      await p.waitForFunction(() => /Saved/.test(document.querySelector('.save-status')?.textContent || ''), null, { timeout: 15000 });
      const deadline = Date.now() + 20000;
      let live = await read();
      while (live.spending <= after.spending) {
        if (Date.now() > deadline) fail('the phone\'s purchase never reached the open forecast');
        await page.evaluate(() => window.dispatchEvent(new Event('focus'))); // as when switching back to the app
        await page.waitForTimeout(700);
        live = await read();
      }
      consistent(live, 'after the phone\'s purchase');
      if (live.total <= after.total) fail('Going out should grow with the new purchase');
    });

    if (problems.length) fail(`script errors:\n  ${problems.join('\n  ')}`);
    console.log('\nThe click-through test passed.');
  } catch (err) {
    console.error(`\n✗ ${current}\n  ${err.message}`);
    for (const device of [computer, phone]) {
      if (device) await device.page.screenshot({ path: join(OUT, `failure-${device.name}.png`), fullPage: true }).catch(() => {});
    }
    if (problems.length) console.error(`  Script errors:\n    ${problems.join('\n    ')}`);
    console.error(`  Screenshots: ${OUT}`);
    process.exitCode = 1;
  } finally {
    await browser.close();
    server.kill();
    await rm(temp, { recursive: true, force: true });
  }
}

await main();

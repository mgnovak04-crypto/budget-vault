# Budget Vault

A private, **end-to-end encrypted** budget app that helps you take control of
your money: track spending, see what's left each month, plan a debt payoff,
and forecast next year from this year's numbers. It works in kroner, dollars,
euros or pounds.

**Live app:** <https://mgnovak04-crypto.github.io/budget-vault/> (after the one-time [setup](docs/SETUP.md))

## What it does

- **Dashboard.** What's left over this month, and **what's left until payday**: your last pay minus this pay period's bills, debt payments, savings and spending, spread over the days until your next payday (tap "How this is worked out" to see the sums). Also where your income goes, upcoming bills to tick off, your recent activity, and plain-language insights (overspending pace, categories running above normal, minimum payments that don't cover interest, and more).
- **Quick add.** On a phone, the **+** button above the tab bar adds an expense from any page; on a computer, press **N**. The amount comes first, the places you buy from most are one tap away, and the category is guessed as you type. Typing a bill's or debt's name points you to marking it paid instead, so nothing is counted twice.
- **Transactions: everything in one list.** Spending, one-off income, bills you've marked paid, debt payments and money moved to savings, grouped by day with each day's total. Search and filter by type, category or month, or look across all months. **To pay soon** lists this month's unpaid bills and debt payments, plus next month's bills due within a month, each one tap from paid. Tap any entry to correct its amount or date, and most changes can be undone from the message that pops up. **Split** one purchase across categories (groceries and household goods from the same shop); a bank import still recognizes it. On a phone the list comes first and the month's totals fold into one line.
- **Where your money went.** A pie chart on the Transactions page breaks the month down by category (tick **Include bills** to add the bills you've marked paid), or switch to **Money in** to see one-off income by type. Tap a name to list just those entries. On a phone it opens from the totals line.
- **Your own categories and income types.** Add a spending category or an income type straight from the add dialog (**+ New**), or rename and remove them in Settings. Income comes with types such as Vipps, birthday money, gift money, side jobs, sold items and tax refunds; bank imports file money mentioning Vipps as Vipps.
- **Bank import.** Import your bank's CSV export. Norwegian (DNB/Nordea-style), US and UK formats are recognized and categories are guessed. Payments to your bills, debts and savings goals are recognized too: rent ticks off the right month with the bank's date and amount, a card payment comes off the card's balance, a transfer to a goal adds to it. Pick what any row is from a list, and the next import remembers your choice. Duplicates, transfers between your own accounts and your regular pay are left unticked so nothing is counted twice, and the whole import can be undone.
- **Pay that comes early.** Your payday is the latest day your pay comes (the 15th, or the Friday before when that's a weekend). When it lands earlier, tap **Pay arrived** on the dashboard (offered in the days before payday), or import your bank statement and it's recorded for you: "left until payday" then runs from that day to your next payday. Nothing to enter if it comes on time. **Change payday** (a new job, a new day) asks for the last pay on the old day and the first on the new one, so the month you switch is one longer pay period.
- **Fixed bills and income.** Rent, insurance and subscriptions, weekly to yearly, and your payday (paydays on a weekend move to the Friday before, if that's how you're paid). Yearly bills are spread into a monthly set-aside. Marking a bill paid records the payment the moment you tap it, even when you pay early or ahead for next month; if a monthly bill came in higher or lower, change the amount and that month's budget uses what you paid. **Add to calendar** puts bills, debt payments and paydays in your phone's calendar, with a reminder the day before each bill. Or turn on **bill reminders** (Settings) for a notification the evening before each bill or debt payment, and on payday; they're encrypted for your devices, so the server can't read them. Also finds forgotten subscriptions hiding in your transactions.
- **Budgets** per category, filled from your own averages in one click. Tick **Carry over** on a category and what's left at the end of the month moves into the next one (overspending takes from it), like an envelope.
- **Debts and payoff planner.** Compares **avalanche** (highest interest first) with **snowball** (smallest balance first) and minimum payments only, or set **your own order** (say, a loan from family first) and see what it costs. Shows your debt-free date, total interest, payoff order, a balance chart, and "what if I paid more?".
- **Trips and holidays.** Plan trips, Christmas, Easter (dates calculated for every year) and extra income such as holiday pay (*feriepenger*) or the half-tax month. You see what's coming over the next two years and how much to set aside each month. It also spots last year's expensive months for you.
- **Next-month forecast.** Next month from the month before: each category's spending last month (or this month so far, scaled up, or a 3-month average), plus the paydays, bills, minimum debt payments and savings actually due next month and any trips you've planned. Shows what's left over, what's different (a yearly bill, an extra payday), which budgets it goes over, and can set your budgets from it. A summary sits on the Dashboard.
- **Next-year forecast.** Month by month, from your salary (with an expected raise) and your spending in the same month last year, plus inflation, bills in the months they're due, your debt payoff plan and planned trips. Flags tight months, then save the plan and track actual vs. planned during the year.
- **Reports and averages.** Spending per category for last month and the 3-, 6- and 12-month averages, a 12-month trend, a "typical month", a 50/30/20 check, a year in review, and a **financial health checklist**.
- **Savings goals** with an emergency-fund calculator, plus a **net worth** tracker.

## Use it on your iPhone

Open the live app in **Safari**, tap **Share**, then **Add to Home Screen**. Budget Vault
then opens full screen with its own icon and a tab bar at the bottom, laid out for
the phone. The first time you sign in from the Home Screen, the link in the email
opens in Safari instead (iPhone keeps the two apart). Safari then shows a one-time
code: copy it, go back to Budget Vault and tap **Paste**. Your budget is the same on
every device you sign in on.

## Use it on your phone and computer

Sign in with the same email on both, and they stay in step by themselves:

- **Changes reach your other devices within about 15 seconds** while the app is open,
  and right away when you switch back to it. A short "Updated from your other device"
  note tells you when that happens.
- **Changes from two devices are combined, not overwritten.** Add purchases on your
  phone while you plan on your computer, and both are kept. If both devices change
  the same thing, the change saved last wins field by field, so a new amount from one
  and a new note from the other both survive. Something edited on one device and
  deleted on the other is kept, and debt payments recorded on either device all count.
- **It works without a connection.** On a phone signed in with **Remember this device**
  ticked, Budget Vault opens and unlocks with no signal. What you add is kept
  (encrypted) on the phone, the top bar shows **Offline**, and it uploads by itself
  when you're back online ("Back online. Your changes are uploaded.").

Good to know:

- The phone saves the app for offline use each time you open it online. After an
  update (including this one), open it once online before relying on it offline.
- Keep **Remember this device** ticked on your own phone. Without it, you have to
  sign in again (online) after the app has been closed. A remembered sign-in lasts
  30 days; after that, sign in again while online.
- Don't sign out while the top bar says **Offline**: signing out deletes changes
  that haven't uploaded yet. The app asks before it does.
- If one device is still running an older version of the app (it was left open
  during an update), what it saves doesn't erase newer details such as your payday:
  the updated device puts them back the next time it syncs.

## Security in one paragraph

You sign in with a one-time link sent to your email (it only signs you in where you asked for it; opened anywhere else, it shows a code to paste back there), then unlock your vault with a
**master password that never leaves your device**. Everything is encrypted in your
browser (AES-256-GCM, with keys from PBKDF2-SHA256 at 600,000 rounds) before it is
saved, so the server stores only scrambled data it cannot read. There is no
third-party JavaScript, no tracking, a strict Content Security Policy, and the app
locks itself when you step away. Details are in [SECURITY.md](SECURITY.md).

## Try it locally (no accounts needed)

macOS comes with Ruby, which runs a local test server that imitates the sign-in
service. Sign-in codes are shown on screen instead of being emailed.

```bash
ruby dev/server.rb
```

Then open <http://localhost:8787>. Data stays in `dev/.mock-db.json` on your computer.
(With Ruby 3 or newer, run `gem install webrick` once first.)

## Tests

- `npm test` runs the unit tests in Node; they also run in the browser at
  <http://localhost:8787/tests/> while the local server is running.
- `npm run e2e` clicks through the whole app in Chromium on a computer and a phone:
  signing up, payday, bills and debts, quick add, a bank import, paying ahead, undo,
  locking, and a change made on the phone reaching the computer. It starts its own
  local server with a throwaway database, so your demo data isn't touched. It needs
  Playwright (`npm install --no-save playwright && npx playwright install chromium`).

GitHub runs both on every pull request, and again before every deploy.

## Put it online

Follow [docs/SETUP.md](docs/SETUP.md): create a free Supabase project, run one SQL
script, and add two repository variables. Every push to `main` then runs the tests
and deploys to GitHub Pages.

## Project layout

```
app/                 The web app (static files, deployed to GitHub Pages)
  js/crypto.js       Encryption: key derivation, wrapping, AES-GCM
  js/supabase.js     Minimal client for Supabase Auth + the encrypted vault row
  js/vault.js        Saving, syncing between devices, and changes made offline
  js/merge.js        Combines changes made on two devices
  js/device.js       The encrypted copy kept on this device
  js/offline.js      Saves the app's own files so it opens without a connection
  sw.js              Service worker that serves those saved files when offline
  js/finance.js      Budget maths: averages, payoff simulation, forecast, insights
  js/csv.js          Reading bank statements, and CSV export
  js/bankimport.js   Matching statement rows to spending, bills, debts and savings
  js/calendar.js     Bills, debt payments and paydays as a calendar file
  js/reminders.js    Bill reminders: when to send them, and encrypting them for each device
  js/views/          One file per page
supabase/setup.sql   Database table, Row Level Security and account deletion
supabase/reminders.sql, reminders-cron.sql, functions/  Bill reminders (optional)
scripts/configure.mjs  Writes the Supabase settings into the site at deploy time
dev/server.rb        Local demo server (mock sign-in and database)
tests/               Unit tests (run in the browser locally and in Node on GitHub)
tests/e2e/           Click-through test of the whole app (Playwright)
```

---

Budget Vault is a planning tool, not financial advice.

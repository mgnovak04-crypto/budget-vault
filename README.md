# Budget Vault

A private, **end-to-end encrypted** budget app that helps you take control of
your money: track spending, see what's left each month, plan a debt payoff,
and forecast next year from this year's numbers. It works in kroner, dollars,
euros or pounds.

**Live app:** <https://mgnovak04-crypto.github.io/budget-vault/> (after the one-time [setup](docs/SETUP.md))

## What it does

- **Dashboard.** What's left over this month, a safe-to-spend-per-day amount, where your income goes, upcoming bills, and plain-language insights (overspending pace, categories running above normal, minimum payments that don't cover interest, and more).
- **Spending tracker.** Add transactions or import your bank's CSV export. Norwegian (DNB/Nordea-style), US and UK formats are recognized, categories are guessed and then learned from your choices, and duplicates, transfers and your fixed bills are skipped so nothing is counted twice.
- **Fixed bills and income.** Rent, insurance and subscriptions, weekly to yearly. Yearly bills are spread into a monthly set-aside. Also finds forgotten subscriptions hiding in your transactions.
- **Budgets** per category, filled from your own averages in one click.
- **Debts and payoff planner.** Compares **avalanche** (highest interest first) with **snowball** (smallest balance first) and minimum payments only. Shows your debt-free date, total interest, payoff order, a balance chart, and "what if I paid more?".
- **Trips and holidays.** Plan trips, Christmas, Easter (dates calculated for every year) and extra income such as holiday pay (*feriepenger*) or the half-tax month. You see what's coming over the next two years and how much to set aside each month. It also spots last year's expensive months for you.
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
The automated tests run at <http://localhost:8787/tests/>.

## Put it online

Follow [docs/SETUP.md](docs/SETUP.md): create a free Supabase project, run one SQL
script, and add two repository variables. Every push to `main` then runs the tests
and deploys to GitHub Pages.

## Project layout

```
app/                 The web app (static files, deployed to GitHub Pages)
  js/crypto.js       Encryption: key derivation, wrapping, AES-GCM
  js/supabase.js     Minimal client for Supabase Auth + the encrypted vault row
  js/finance.js      Budget maths: averages, payoff simulation, forecast, insights
  js/csv.js          Bank statement import/export
  js/views/          One file per page
supabase/setup.sql   Database table, Row Level Security and account deletion
scripts/configure.mjs  Writes the Supabase settings into the site at deploy time
dev/server.rb        Local demo server (mock sign-in and database)
tests/               Unit tests (run in the browser locally and in Node on GitHub)
```

---

Budget Vault is a planning tool, not financial advice.

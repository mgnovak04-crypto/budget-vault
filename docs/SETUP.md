# Setting up Budget Vault

The app is hosted for free on GitHub Pages. To sign in it uses a free
[Supabase](https://supabase.com) project, which emails you a secure sign-in link
and stores your **encrypted** budget. Supabase never sees your master password or
any readable financial data.

> **Status for this repository:** steps 1-3 are already done (project
> `ciivionmdtzbgpbdykhz`, North EU / Ireland). Only step 4 is left.

## 1. Create a Supabase project

1. Sign up at <https://supabase.com> (signing in with GitHub is easiest).
2. Click **New project** and pick the free plan and the region closest to you.

## 2. Create the database table

1. Open **SQL Editor** → **New query**.
2. Paste everything from [`supabase/setup.sql`](../supabase/setup.sql) and click **Run**.
   Supabase warns about "destructive operations": these are only the
   `drop … if exists` lines that make the script safe to re-run. Confirm.
   You should see *Success. No rows returned*.

This creates one table where each user can reach only their own encrypted row,
plus a function that lets you delete your account from inside the app.

## 3. Point sign-in links at the app

1. **Authentication** → **URL Configuration**:
   - **Site URL:** `https://mgnovak04-crypto.github.io/budget-vault/`
   - **Redirect URLs** → **Add URL:** `https://mgnovak04-crypto.github.io/budget-vault/`
2. **Authentication** → **Sign In / Providers** → **Email**: set **Email OTP expiration**
   to `900` seconds (links stop working after 15 minutes). Save.

Supabase's built-in email sends a **sign-in link**. The app uses the secure PKCE
method, so a link only works in the browser where it was requested. If you later
add your own email provider (SMTP) and put `{{ .Token }}` in the email templates,
the app also accepts the typed code.

## 4. Connect the app to Supabase (the last step)

1. In Supabase open **Project Settings** → **API Keys** and copy the
   **Publishable key** (it starts with `sb_publishable_`). **Never use the secret key.**
2. In GitHub open this repository's **Settings** → **Secrets and variables** →
   **Actions** → **Variables** tab. Make sure these two exist (add any that are missing
   with **New repository variable**):
   - `SUPABASE_URL` = `https://ciivionmdtzbgpbdykhz.supabase.co`
   - `SUPABASE_PUBLISHABLE_KEY` = the publishable key you copied

   Both values are public by design. Your data is protected by end-to-end
   encryption and Row Level Security, not by hiding them.
3. Open the **Actions** tab → **Test and deploy to GitHub Pages** → **Run workflow**.
   After about a minute the app is live at
   <https://mgnovak04-crypto.github.io/budget-vault/>.

## 5. Start using it

1. Open the app, enter **the same email address as your Supabase account** (see the
   email limits below), and open the link in the email **in the same browser**.
2. Choose a **master password**. It encrypts your data on your device, and no one can reset it.
3. **Save your recovery key** somewhere safe and offline. It's the only way back in if you forget the master password.
4. Pick your currency on the dashboard (NOK, USD, EUR, GBP, …) and follow the *Get started* steps.

## 6. Bill reminders on your phone (optional)

> **Status for this repository:** done. The tables, the `budget-vault-reminders`
> function and the 5-minute schedule are set up in project `ciivionmdtzbgpbdykhz`.

Budget Vault can send a notification the evening before a bill or debt payment is
due, and on payday. The reminders are encrypted on your devices with a key the
server never sees, so the server only knows *when* to send something.

1. **SQL Editor** → run [`supabase/reminders.sql`](../supabase/reminders.sql).
2. Deploy the Edge Function in [`supabase/functions/budget-vault-reminders`](../supabase/functions/budget-vault-reminders)
   with JWT verification **off** (it checks sign-ins itself):
   `supabase functions deploy budget-vault-reminders --no-verify-jwt`.
   It makes its own sending keys the first time it runs; there are no secrets to add.
3. **SQL Editor** → run [`supabase/reminders-cron.sql`](../supabase/reminders-cron.sql)
   after putting your project's reference in the URL. It checks for due reminders every 5 minutes.
4. In the app: **Settings** → **Bill reminders** → **Turn on**. On an iPhone this only
   works in the app opened from the Home Screen (iOS 16.4 or later).

## Good to know

- **Email limits.** Supabase's built-in email only delivers to the members of your
  Supabase organization (you), and only about 2 emails an hour. That's fine for personal
  use. To let family or friends sign in, add an email provider such as
  [Resend](https://resend.com) under **Authentication** → **Emails** → **SMTP Settings**.
- **Make it just yours.** After your own account works, you can turn off
  **Allow new users to sign up** under **Authentication** → **Sign In / Providers**.
- **Free projects pause** after a week without any activity. If the app says it can't
  reach the server, open your Supabase dashboard and click **Restore project**. Your data is kept.
- **Backups.** In the app, open *Settings* → *Backups & exports* → *Encrypted backup* now and then.
- **Try it without any accounts:** see *Try it locally* in the [README](../README.md).

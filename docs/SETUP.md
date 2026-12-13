# Setting up Budget Vault (about 10 minutes)

The app is hosted for free on GitHub Pages. To sign in it needs a free
[Supabase](https://supabase.com) project, which sends the emailed login codes and
stores your **encrypted** budget. Supabase never sees your master password or
any readable financial data.

You only do this once.

## 1. Create a Supabase project

1. Go to <https://supabase.com> and sign up (signing in with GitHub is easiest).
2. Click **New project**.
   - **Name:** `budget-vault`
   - **Database password:** click *Generate* and save it in your password manager. The app never needs it.
   - **Region:** the one closest to you (for Norway: *North EU (Stockholm)*).
3. Click **Create new project** and wait a minute while it starts.

## 2. Create the database table

1. In the left menu open **SQL Editor** → **New query**.
2. Open [`supabase/setup.sql`](../supabase/setup.sql) from this repository, copy everything, and paste it in.
3. Click **Run**. You should see *Success. No rows returned*.

This creates one table where each user can reach only their own encrypted row,
plus a function that lets you delete your account from inside the app.

## 3. Send 6-digit codes instead of links

1. Open **Authentication** → **Emails** (sometimes called *Email Templates*).
2. Open the **Magic link** template and replace the message body with:

   ```html
   <h2>Your Budget Vault code</h2>
   <p>Enter this code to sign in:</p>
   <p style="font-size: 28px; letter-spacing: 4px;"><strong>{{ .Token }}</strong></p>
   <p>It expires in 10 minutes. If you didn't ask for it, you can ignore this email.</p>
   ```

3. Do the same for the **Confirm signup** template (it's used the first time you sign in).
4. Open **Authentication** → **Sign In / Providers** → **Email** and set
   **Email OTP Expiration** to `600` (10 minutes). Save.
5. Open **Authentication** → **URL Configuration** and set **Site URL** to
   `https://mgnovak04-crypto.github.io/budget-vault/`. Save.

## 4. Connect GitHub to Supabase

1. In Supabase open **Project Settings** → **API Keys** (or click **Connect** at the top).
   Copy two values:
   - the **Project URL**, like `https://abcdefghijklmnop.supabase.co`
   - the **Publishable key** (starts with `sb_publishable_`). If you only see legacy
     keys, use the `anon` `public` key. **Never use the secret / service_role key.**
2. In this GitHub repository open **Settings** → **Secrets and variables** → **Actions** →
   the **Variables** tab → **New repository variable**, and add:
   - `SUPABASE_URL` = your Project URL
   - `SUPABASE_PUBLISHABLE_KEY` = your publishable key

   Both values are public by design. Your data is protected by end-to-end
   encryption and Row Level Security, not by hiding them.
3. Open the **Actions** tab → **Test and deploy to GitHub Pages** → **Run workflow**.
   After about a minute the app is live at
   <https://mgnovak04-crypto.github.io/budget-vault/>.

## 5. Start using it

1. Open the app and enter your email. Type in the 6-digit code that arrives.
2. Choose a **master password**. It encrypts your data on your device, and no one can reset it.
3. **Save your recovery key** somewhere safe and offline. It's the only way back in if you forget the master password.
4. Pick your currency on the dashboard (NOK, USD, EUR, GBP, …) and follow the *Get started* steps.

## Good to know

- **Email limits.** Supabase's built-in email service only delivers to the addresses
  of your Supabase team members (that's you), and only about 2 emails an hour. That's
  fine for personal use. To let family or friends sign in, set up a free email
  provider such as [Resend](https://resend.com) under **Authentication** → **Emails** →
  **SMTP Settings**.
- **Make it just yours.** After your own account works, you can turn off
  **Allow new users to sign up** under **Authentication** → **Sign In / Providers**.
- **Free projects pause** after a week without any activity. If the app says it can't
  reach the server, open your Supabase dashboard and click **Restore project**. Your data is kept.
- **Backups.** In the app, open *Settings* → *Backups & exports* → *Encrypted backup* now and then.
- **Try it without any accounts:** see *Try it locally* in the [README](../README.md).

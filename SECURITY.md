# Security

Budget Vault is designed so that **nobody but you can read your budget**: not
the hosting provider, not the database, and not whoever runs the deployment.

## How your data is protected

| Layer | What it does |
|---|---|
| End-to-end encryption | Your budget is encrypted in your browser with **AES-256-GCM** before it is saved. Every save uses a fresh random 96-bit IV, and every ciphertext is bound to your account id as authenticated data, so it can't be swapped between accounts. |
| Master password | Never leaves your device. It is stretched with **PBKDF2-HMAC-SHA256 (600,000 iterations, random 128-bit salt)**, then HKDF-SHA256 derives a key-encryption key. |
| Data key | A random 256-bit key encrypts your data. It is stored only *wrapped* (encrypted) by your master-password key and, separately, by your recovery key, so changing your password never re-encrypts your data. In memory it is a non-extractable Web Crypto key. |
| Recovery key | 160 random bits, shown once as 32 characters. It can unwrap the data key if you forget your master password. |
| Sign-in | Passwordless: a one-time link (or code) sent to your email by Supabase Auth. Links use **PKCE**, so they only complete sign-in in the browser that requested them, and a forwarded or intercepted link is useless. Opened anywhere else (for example in Safari, when sign-in started in the Home Screen app, which keeps separate storage), a link shows its one-time code so it can be pasted back where sign-in started; the code is useless without the secret kept there, but the app warns never to share it, since whoever requested the email could use it. Opening the vault also needs the master password, so someone with only access to your email can't read your data. |
| Database | One row per user. Postgres Row Level Security limits every request to the signed-in user's own row; anonymous visitors have no access at all. A trigger enforces version numbers, and a save only replaces the exact copy it was based on (same version and save time), so two devices can't silently overwrite each other. When another device saved first, your device combines both sets of changes itself (only it can read them) and saves again. |
| Copy on this device | So the app can open and save without a connection, the browser's storage (IndexedDB) keeps the same encrypted vault the server has and, while offline, your encrypted changes that haven't uploaded yet. Nothing readable and no keys are written to the device; it opens only with your master password. It is kept between visits only if you chose "remember this device" (otherwise only until unsaved changes upload), and deleted when you sign out, delete your account or erase the vault. |
| Offline app files | A service worker serves the app's own files (page, scripts, styles, icons) from a cache so the app opens offline. It never sees your data or your requests to the server, and never adds anything to the cache itself; the page saves only files from the exact version it is running. Trusted Types still blocks everything except one policy, which accepts only the service worker's own address. |
| Browser hardening | Strict Content Security Policy (only this site's own scripts, network access only to your Supabase project, no inline scripts or `eval`), Trusted Types enforced, no third-party JavaScript, no analytics or trackers, no cookies, `no-referrer`, and the app refuses to run inside frames. |
| Sessions | Kept for the browser tab only, unless you choose "remember this device" (then up to 30 days). The vault auto-locks after inactivity (5-60 minutes) and wipes keys and data from memory. |
| Bill reminders (optional) | Each device that turns them on gets its own random key, kept on that device (IndexedDB, not extractable) and inside your encrypted vault, so your other devices can prepare its reminders too. Every reminder is encrypted with that key (AES-256-GCM) before it leaves your device, then sent through the browser's push service with standard Web Push encryption. The service worker decrypts it on arrival. |
| Exports | CSV exports guard against spreadsheet formula injection. Readable exports, and the calendar file of bills and paydays, are clearly marked as unencrypted. |

## What the server can see

Supabase stores your **email address** (needed to send sign-in links), standard
authentication metadata (sign-in times and IP addresses in its logs), the **size**
of your encrypted vault, and **when** it changes. It cannot see amounts, names,
categories, debts, or anything else inside the vault.

If you turn on bill reminders, it also stores each device's push address (at Apple,
Google or Mozilla) and **when** each reminder is due, which shows roughly when your
bills and paydays fall, but not what they are or how much. The push services see
only that a notification was sent to that device.

## Limits worth knowing

- **Forgotten master password + lost recovery key = data cannot be recovered.** That is the trade-off of true end-to-end encryption. Keep encrypted backups (Settings → Backups & exports).
- Someone who gets into your email can sign in and **delete or overwrite** the encrypted vault, but still can't read it. Protect your email account with two-factor authentication.
- Web apps trust the code they are served. Protect the GitHub account that hosts this repository with two-factor authentication, since a malicious change to the site's code could capture passwords typed into it.
- A device with malware or a malicious browser extension can read what's on screen. Use a trusted device.
- A device that is offline still opens with the master password it knew when it was last online. After changing your master password or recovery key, open Budget Vault once online on each device, so the encrypted copy kept there is updated.

## Reporting a vulnerability

Please use GitHub's **private vulnerability reporting** (Security tab → *Report a vulnerability*) rather than opening a public issue.

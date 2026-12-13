// Screens shown before the vault is open: sign in with an emailed code, create a
// master password, save the recovery key, unlock, and recover.

import { h, fill, icon, field, input, passwordInput, checkbox, errorText, busy, downloadFile, toast, recoveryKeyBox } from '../dom.js';

/** Clears a form's error message as soon as the person edits anything. */
function clearOnInput(form, error) {
  form.addEventListener('input', () => { error.textContent = ''; });
  return form;
}
import { passwordStrength } from '../crypto.js';
import { parseSignInInput } from '../supabase.js';

/**
 * True when Budget Vault was opened from the Home Screen as an app. Links in
 * emails then open in the web browser instead, which keeps its own storage.
 */
function isStandaloneApp() {
  return Boolean(globalThis.matchMedia?.('(display-mode: standalone)').matches || globalThis.navigator?.standalone === true);
}

function layout(title, lead, body, { wide = false } = {}) {
  return h('div', { class: 'auth' },
    h('div', { class: ['auth-card', wide && 'wide'] },
      h('div', { class: 'auth-brand' }, h('img', { src: 'icon.svg', alt: '' }), 'Budget Vault'),
      h('h1', title),
      lead ? h('p', { class: 'lead' }, lead) : null,
      body,
      h('div', { class: 'auth-foot' }, icon('shield'),
        h('span', 'End-to-end encrypted. Your budget is encrypted on this device with your master password before it is saved, so no one else - not even the server - can read it.'))));
}

function notice(text, kind = 'info') {
  return text ? h('div', { class: ['callout', kind] }, icon(kind === 'danger' ? 'alert' : 'info'), h('div', text)) : null;
}

export function renderLoading(root, message) {
  root.replaceChildren(h('p', { class: 'boot' }, message));
}

export function renderProblem(root, { message, onRetry, onSignOut }) {
  root.replaceChildren(layout('Something went wrong', null, h('div', { class: 'stack' },
    notice(message, 'danger'),
    h('div', { class: 'row' },
      h('button', { type: 'button', class: 'btn btn-primary', onclick: onRetry }, 'Try again'),
      h('button', { type: 'button', class: 'btn', onclick: onSignOut }, 'Sign out')))));
}

export function renderNotConfigured(root) {
  root.replaceChildren(layout('Almost ready', 'This copy of Budget Vault isn\'t connected to a Supabase project yet.',
    h('div', { class: 'stack' },
      h('ol', { class: 'step-list' },
        h('li', 'Create a free Supabase project and run supabase/setup.sql in its SQL editor.'),
        h('li', 'In your GitHub repository, add the variables SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY.'),
        h('li', 'In the Actions tab, run "Test and deploy to GitHub Pages" again.')),
      h('p', { class: 'muted small' }, 'Full step-by-step instructions are in docs/SETUP.md in the project repository.'))));
}

// ---------- Sign in (emailed link or one-time code) ----------

export function renderSignIn(root, { notice: message, dev, sendCode, verifyCode, exchangeLinkCode, onSignedIn }) {
  let email = '';
  let remember = false;
  let devCode = '';
  const standalone = isStandaloneApp();

  function emailStep(info) {
    const emailInput = input({ type: 'email', name: 'email', required: true, autocomplete: 'email', maxlength: 254, placeholder: 'you@example.com', value: email });
    const rememberBox = checkbox('Remember this device for 30 days', remember);
    const error = errorText();
    const submit = h('button', { type: 'submit', class: 'btn btn-primary btn-block' }, 'Email me a sign-in link');
    const form = h('form', { class: 'stack', novalidate: true }, notice(info), field('Email address', emailInput), rememberBox.el, error, submit);
    clearOnInput(form, error);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      busy(submit, error, async () => {
        const value = emailInput.value.trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) throw new Error('Please enter a valid email address.');
        remember = rememberBox.box.checked;
        const result = await sendCode(value, remember);
        devCode = dev && typeof result?.dev_code === 'string' ? result.dev_code : '';
        email = value;
        checkEmailStep();
      }, 'Sending…')();
    });
    root.replaceChildren(layout('Sign in', 'We\'ll email you a secure sign-in link. New here? The same step creates your account.', form));
    emailInput.focus();
  }

  function checkEmailStep() {
    const codeInput = input({
      class: 'input code-input', name: 'code', autocomplete: 'one-time-code',
      inputmode: standalone ? 'text' : 'numeric', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false',
      maxlength: 2048, placeholder: standalone ? 'Paste the code here' : '••••••', 'aria-label': 'Sign-in code',
    });
    // The emailed code is a few digits, shown big and spaced out; a code from a link
    // is long, so it (and the "Paste the code here" hint) is shown at normal size.
    const sizeToContent = () => {
      const value = codeInput.value.replace(/\s/g, '');
      codeInput.classList.toggle('long', value ? !/^\d{1,10}$/.test(value) : standalone);
    };
    codeInput.addEventListener('input', sizeToContent);
    sizeToContent();
    const error = errorText();
    const submit = standalone
      ? h('button', { type: 'submit', class: 'btn btn-primary', style: { flex: '1' } }, 'Continue')
      : h('button', { type: 'submit', class: 'btn btn-block' }, 'Continue with code');
    // In the Home Screen app the code arrives by copy and paste from the browser.
    const paste = standalone && navigator.clipboard?.readText
      ? h('button', { type: 'button', class: 'btn' }, icon('copy'), 'Paste')
      : null;
    const resend = h('button', { type: 'button', class: 'btn btn-ghost btn-sm', disabled: true }, 'Send again');
    let seconds = 60;
    const tick = () => {
      if (!resend.isConnected) return;
      seconds -= 1;
      resend.disabled = seconds > 0;
      resend.textContent = seconds > 0 ? `Send again (${seconds}s)` : 'Send again';
      if (seconds > 0) setTimeout(tick, 1000);
    };
    setTimeout(tick, 0);
    const devNotice = h('div');
    const showDevCode = () => fill(devNotice, dev
      ? notice(devCode
        ? `Local demo mode - no real email is sent. Your code is ${devCode}.`
        : 'Local demo mode: the code is printed in the terminal window running the dev server.', 'warning')
      : null);
    showDevCode();
    resend.addEventListener('click', busy(resend, error, async () => {
      const result = await sendCode(email, remember);
      if (dev && typeof result?.dev_code === 'string') {
        devCode = result.dev_code;
        showDevCode();
      }
      toast('A new email is on its way.');
      seconds = 61;
      setTimeout(tick, 0);
    }));
    const form = h('form', { class: 'stack', novalidate: true },
      devNotice,
      standalone
        ? h('div', { class: 'callout' }, icon('info'), h('div', {},
          h('strong', 'Open the link in the email'),
          'It opens in your web browser, which then shows a one-time code. Copy it, come back to Budget Vault and paste it below. The link works once and expires soon. Check your spam folder if the email doesn\'t arrive.'))
        : h('div', { class: 'callout' }, icon('info'), h('div', {},
          h('strong', 'Open the link in the email'),
          'Open it in this browser to finish signing in. You can close this tab afterwards. The link works once and expires soon. Check your spam folder if it doesn\'t arrive.')),
      standalone
        ? field('Sign-in code', codeInput)
        : field('Got a code instead?', codeInput, 'The code from the email, or the one shown when the link opens in another app or on another device.'),
      error,
      standalone ? h('div', { class: 'row' }, paste, submit) : submit,
      h('div', { class: 'row between' },
        h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => emailStep() }, 'Use a different email'),
        resend));
    clearOnInput(form, error);
    paste?.addEventListener('click', async () => {
      try {
        codeInput.value = (await navigator.clipboard.readText()).trim();
      } catch {
        error.textContent = 'Couldn\'t read what you copied. Press and hold the code box, then choose Paste.';
        return;
      }
      sizeToContent();
      error.textContent = '';
      if (parseSignInInput(codeInput.value)) form.requestSubmit();
      else error.textContent = 'That doesn\'t look like a sign-in code. Copy the code shown after you open the link, then try again.';
    });
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      busy(submit, error, async () => {
        const entry = parseSignInInput(codeInput.value);
        if (entry?.kind === 'email-link') {
          throw new Error('That\'s the link from the email. Open it instead - if it opens somewhere else, it shows a code to paste here.');
        }
        if (entry?.kind === 'link') await exchangeLinkCode(entry.value);
        else if (entry?.kind === 'otp') await verifyCode(email, entry.value, remember);
        else {
          throw new Error(standalone
            ? 'Paste the code shown after you open the link in the email.'
            : 'Enter the code from the email, or open the link in the email.');
        }
        onSignedIn();
      }, 'Verifying…')();
    });
    root.replaceChildren(layout('Check your email', h('span', 'We sent a sign-in email to ', h('strong', email), '.'), form));
  }

  emailStep(message);
}

/**
 * Shown when an emailed link opens somewhere that didn't ask for it - typically
 * Safari, when sign-in started in the Home Screen app (each keeps its own storage),
 * or another device. The one-time code only works together with the secret kept
 * where sign-in started, so it is safe to carry it back there by copy and paste.
 */
export function renderLinkHandoff(root, { code, onSignInHere }) {
  const copy = h('button', { type: 'button', class: 'btn btn-primary btn-block' }, icon('copy'), 'Copy code');
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(code);
      copy.replaceChildren(icon('check'), 'Copied');
      toast('Copied. Now go back to Budget Vault and paste it.');
    } catch {
      toast('Copying didn\'t work. Press and hold the code to copy it instead.', 'error');
    }
  });
  const groups = code.includes('-') ? code.split('-').map((g, i, all) => (i < all.length - 1 ? `${g}-` : g)) : code.match(/.{1,8}/g);
  root.replaceChildren(layout('Finish signing in',
    'This sign-in link opened somewhere other than where you asked for it - for example in Safari, after you started in Budget Vault on your Home Screen.',
    h('div', { class: 'stack' },
      h('ol', { class: 'step-list' },
        h('li', 'Copy this one-time code.'),
        h('li', 'Go back to Budget Vault where you asked for the email.'),
        h('li', 'Paste the code there and continue.')),
      h('div', { class: 'recovery-key', 'aria-label': 'One-time sign-in code' }, groups.map((g) => h('span', g))),
      copy,
      notice('Only paste this code into Budget Vault on your own device, and never share it with anyone. It works once, for a few minutes.', 'warning'),
      h('button', { type: 'button', class: 'btn btn-ghost btn-block', onclick: onSignInHere }, 'Sign in on this browser instead'))));
}

// ---------- Master password ----------

function strengthMeter(passwordEl) {
  const bars = [0, 1, 2, 3].map(() => h('i'));
  const label = h('span', { class: 'field-hint' }, 'Use at least 12 characters. A few random words work well.');
  const update = () => {
    const result = passwordStrength(passwordEl.value);
    bars.forEach((bar, i) => {
      bar.className = passwordEl.value && i <= Math.max(0, result.score - 1) ? `on-${result.score}` : '';
    });
    label.textContent = passwordEl.value
      ? `${result.label}${result.tips.length ? ` - ${result.tips[0]}` : ''}`
      : 'Use at least 12 characters. A few random words work well.';
    return result;
  };
  passwordEl.addEventListener('input', update);
  return { el: h('div', { class: 'stack-sm' }, h('div', { class: 'strength', 'aria-hidden': 'true' }, bars), label), update };
}

function newPasswordFields() {
  const pw = passwordInput({ name: 'new-password', autocomplete: 'new-password', required: true });
  const confirm = passwordInput({ name: 'confirm-password', autocomplete: 'new-password', required: true });
  const meter = strengthMeter(pw.input);
  return {
    nodes: [field('Master password', pw.el), meter.el, field('Confirm master password', confirm.el)],
    focus: () => pw.input.focus(),
    validate() {
      const result = meter.update();
      if (!result.acceptable) throw new Error(result.tips[0] || 'Please choose a stronger master password.');
      if (pw.input.value !== confirm.input.value) throw new Error("The passwords don't match.");
      return pw.input.value;
    },
  };
}

export function renderCreateVault(root, { email, onCreate, onSignOut }) {
  const fields = newPasswordFields();
  const ack = checkbox('I understand that if I forget my master password and lose my recovery key, no one can recover my data.', false);
  const error = errorText();
  const submit = h('button', { type: 'submit', class: 'btn btn-primary btn-block' }, 'Create my encrypted vault');
  const form = h('form', { class: 'stack', novalidate: true },
    notice(`Signed in as ${email}. Now choose a master password. It's separate from your email sign-in: it encrypts your data on this device, and it is never sent anywhere.`),
    ...fields.nodes,
    ack.el,
    error,
    submit,
    h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: onSignOut }, 'Sign out'));
  clearOnInput(form, error);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(submit, error, async () => {
      const password = fields.validate();
      if (!ack.box.checked) throw new Error('Please confirm you understand how recovery works.');
      await onCreate(password);
    }, 'Encrypting…')();
  });
  root.replaceChildren(layout('Create your master password', null, form));
  fields.focus();
}

export function renderRecoveryKey(root, { recoveryKey, email, onDone, title = 'Save your recovery key' }) {
  const saved = checkbox('I saved my recovery key somewhere safe.', false);
  const done = h('button', { type: 'button', class: 'btn btn-primary btn-block', disabled: true, onclick: onDone }, 'Continue');
  saved.box.addEventListener('change', () => { done.disabled = !saved.box.checked; });
  const body = h('div', { class: 'stack' },
    h('p', 'If you ever forget your master password, this key is the only way back into your data. Store it somewhere safe and offline - a password manager or a printed copy in a drawer.'),
    recoveryKeyBox(recoveryKey),
    h('div', { class: 'row' },
      h('button', {
        type: 'button',
        class: 'btn',
        onclick: async () => {
          try {
            await navigator.clipboard.writeText(recoveryKey);
            toast('Recovery key copied.');
          } catch {
            toast('Copy failed - select the key and copy it manually.', 'error');
          }
        },
      }, icon('copy'), 'Copy'),
      h('button', {
        type: 'button',
        class: 'btn',
        onclick: () => downloadFile('budget-vault-recovery-key.txt',
          `Budget Vault recovery key\nAccount: ${email}\nCreated: ${new Date().toDateString()}\n\n${recoveryKey}\n\n`
          + 'Keep this private. Anyone with this key and access to your email can open your vault.\n'),
      }, icon('download'), 'Download')),
    h('div', { class: 'callout warning' }, icon('alert'),
      h('div', 'This is the only time it will be shown. You can create a new one later in Settings.')),
    saved.el,
    done);
  root.replaceChildren(layout(title, null, body));
}

// ---------- Unlock & recover ----------

export function renderUnlock(root, { email, notice: message, onUnlock, onForgot, onSignOut }) {
  const pw = passwordInput({ name: 'password', autocomplete: 'current-password', required: true });
  const error = errorText();
  const submit = h('button', { type: 'submit', class: 'btn btn-primary btn-block' }, 'Unlock');
  const form = h('form', { class: 'stack', novalidate: true },
    notice(message),
    // A hidden username field helps password managers match the right entry.
    h('input', { type: 'email', name: 'username', autocomplete: 'username', value: email, hidden: true, readonly: true }),
    field('Master password', pw.el),
    error,
    submit,
    h('div', { class: 'row between' },
      h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: onForgot }, 'Forgot master password?'),
      h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: onSignOut }, 'Sign out')));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(submit, error, async () => {
      if (!pw.input.value) throw new Error('Enter your master password.');
      await onUnlock(pw.input.value);
    }, 'Unlocking…')();
  });
  root.replaceChildren(layout('Unlock your vault', h('span', 'Signed in as ', h('strong', email), '.'), form));
  pw.input.focus();
}

export function renderRecover(root, { onRecover, onErase, onBack }) {
  const keyInput = input({ name: 'recovery-key', autocomplete: 'off', spellcheck: 'false', placeholder: 'XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX', required: true });
  const fields = newPasswordFields();
  const error = errorText();
  const submit = h('button', { type: 'submit', class: 'btn btn-primary btn-block' }, 'Reset master password');
  const form = h('form', { class: 'stack', novalidate: true },
    field('Recovery key', keyInput, 'The 32-character key you saved when you created your vault.'),
    ...fields.nodes,
    error,
    submit,
    h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: onBack }, 'Back to unlock'));
  clearOnInput(form, error);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(submit, error, async () => {
      const password = fields.validate();
      await onRecover(keyInput.value, password);
    }, 'Resetting…')();
  });

  const eraseError = errorText();
  const eraseInput = input({ autocomplete: 'off', 'aria-label': 'Type ERASE to confirm' });
  const eraseBtn = h('button', { type: 'button', class: 'btn btn-danger-solid', disabled: true }, 'Erase my data and start over');
  eraseInput.addEventListener('input', () => { eraseBtn.disabled = eraseInput.value.trim() !== 'ERASE'; });
  eraseBtn.addEventListener('click', busy(eraseBtn, eraseError, () => onErase(), 'Erasing…'));
  const erase = h('details', { class: 'disclosure' },
    h('summary', 'Lost your recovery key too?'),
    h('div', { class: 'stack' },
      h('p', { class: 'small' }, 'Without your master password or recovery key, your data cannot be decrypted by anyone. You can erase the encrypted vault and start fresh with the same email.'),
      field('Type ERASE to confirm', eraseInput),
      eraseError,
      eraseBtn));

  root.replaceChildren(layout('Reset your master password', 'Use your recovery key to choose a new master password. Your data stays exactly as it is.',
    h('div', { class: 'stack-lg' }, form, erase)));
  keyInput.focus();
}

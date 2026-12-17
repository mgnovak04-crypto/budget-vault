import {
  h, fill, icon, modal, field, input, select, segmented, passwordInput, errorText, busy, toast, confirmDialog,
  downloadFile, pickFile, recoveryKeyBox,
} from '../dom.js';
import { NUMBER_STYLES, money } from '../format.js';
import {
  passwordStrength, rewrapWithNewPassword, newRecoveryKey, verifyPassword, unlockWithPassword, decryptData,
} from '../crypto.js';
import { AUTO_LOCK_CHOICES, createEmptyData, normalizeData, slugify, usedCategoryIds } from '../store.js';
import { card, callout, currencySelect } from './common.js';
import { deleteAllTransactions } from './transactions.js';
import { support, thisDevice, enableHere, disableHere, sendTest } from '../reminders.js';

const BACKUP_FORMAT = 'budget-vault-encrypted-backup';
const EXPORT_FORMAT = 'budget-vault-export';

function changePasswordDialog(ctx) {
  const current = passwordInput({ autocomplete: 'current-password' });
  const next = passwordInput({ autocomplete: 'new-password' });
  const confirm = passwordInput({ autocomplete: 'new-password' });
  const hint = h('span', { class: 'field-hint' }, 'At least 12 characters. A few random words work well.');
  next.input.addEventListener('input', () => {
    const r = passwordStrength(next.input.value);
    hint.textContent = next.input.value ? `${r.label}${r.tips[0] ? ` - ${r.tips[0]}` : ''}` : 'At least 12 characters.';
  });
  const error = errorText();
  const submit = h('button', { type: 'submit', class: 'btn btn-primary' }, 'Change password');
  const form = h('form', { class: 'stack', novalidate: true },
    h('p', { class: 'small muted' }, 'Your data stays encrypted with the same key; only the password that protects it changes. Your recovery key keeps working.'),
    field('Current master password', current.el),
    field('New master password', next.el),
    hint,
    field('Confirm new password', confirm.el),
    error,
    h('div', { class: 'modal-actions' },
      h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Cancel'),
      submit));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(submit, error, async () => {
      const strength = passwordStrength(next.input.value);
      if (!strength.acceptable) throw new Error(strength.tips[0] || 'Choose a stronger password.');
      if (next.input.value !== confirm.input.value) throw new Error("The new passwords don't match.");
      const result = await rewrapWithNewPassword(ctx.vault.row, ctx.user.id, { currentPassword: current.input.value }, next.input.value);
      await ctx.vault.updateKeys({ kdf: result.kdf, wrapped_key: result.wrappedKey }, result.vaultKey);
      dlg.close();
      toast('Master password changed.');
    }, 'Re-encrypting keys…')();
  });
  const dlg = modal('Change master password', form);
}

function recoveryKeyDialog(ctx) {
  const pw = passwordInput({ autocomplete: 'current-password' });
  const error = errorText();
  const submit = h('button', { type: 'submit', class: 'btn btn-primary' }, 'Create new recovery key');
  const body = h('div');
  const form = h('form', { class: 'stack', novalidate: true },
    h('p', { class: 'small muted' }, 'This replaces your old recovery key - the old one will stop working.'),
    field('Master password', pw.el),
    error,
    h('div', { class: 'modal-actions' }, h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Cancel'), submit));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(submit, error, async () => {
      const result = await newRecoveryKey(ctx.vault.row, ctx.user.id, pw.input.value);
      await ctx.vault.updateKeys({ recovery_wrapped_key: result.recoveryWrappedKey });
      body.replaceChildren(h('div', { class: 'stack' },
        h('p', 'Your new recovery key. Save it somewhere safe and offline - it is only shown once.'),
        recoveryKeyBox(result.recoveryKey),
        h('div', { class: 'row' },
          h('button', {
            type: 'button',
            class: 'btn',
            onclick: async () => {
              try { await navigator.clipboard.writeText(result.recoveryKey); toast('Copied.'); } catch { toast('Copy failed - select and copy it manually.', 'error'); }
            },
          }, icon('copy'), 'Copy'),
          h('button', {
            type: 'button',
            class: 'btn',
            onclick: () => downloadFile('budget-vault-recovery-key.txt', `Budget Vault recovery key\nAccount: ${ctx.user.email}\nCreated: ${new Date().toDateString()}\n\n${result.recoveryKey}\n`),
          }, icon('download'), 'Download'),
          h('button', { type: 'button', class: 'btn btn-primary', onclick: () => dlg.close() }, 'Done'))));
    }, 'Working…')();
  });
  body.append(form);
  const dlg = modal('New recovery key', body);
}

function categoriesCard(ctx) {
  const { data } = ctx;
  const usage = (id) => data.transactions.filter((t) => t.categoryId === id).length + data.bills.filter((b) => b.categoryId === id).length;
  const rows = data.categories.map((c) => {
    const nameInput = input({ value: c.name, maxlength: 40, class: 'input input-sm', 'aria-label': `Name for ${c.name}` });
    nameInput.addEventListener('change', () => {
      const value = nameInput.value.trim();
      if (!value) { nameInput.value = c.name; return; }
      ctx.update((d) => { const cat = d.categories.find((x) => x.id === c.id); if (cat) cat.name = value.slice(0, 40); }, { rerender: false });
    });
    const kind = select([['need', 'Need'], ['want', 'Want']], c.kind, { class: 'select input-sm', 'aria-label': `${c.name} is a need or a want` });
    kind.addEventListener('change', () => {
      ctx.update((d) => { const cat = d.categories.find((x) => x.id === c.id); if (cat) cat.kind = kind.value; }, { rerender: false });
    });
    return h('tr', {},
      h('td', {}, nameInput),
      h('td', {}, kind),
      h('td', { class: 'r muted small' }, String(usage(c.id))),
      h('td', { class: 'actions' }, c.id === 'other' ? null : h('button', {
        type: 'button',
        class: 'icon-btn',
        'aria-label': `Delete ${c.name}`,
        onclick: async () => {
          const ok = await confirmDialog({
            title: `Delete "${c.name}"?`,
            message: 'Transactions and bills in this category move to "Other".',
            confirmLabel: 'Delete category',
            danger: true,
          });
          if (!ok) return;
          ctx.update((d) => {
            d.categories = d.categories.filter((x) => x.id !== c.id);
            for (const t of d.transactions) if (t.categoryId === c.id) t.categoryId = 'other';
            for (const b of d.bills) if (b.categoryId === c.id) b.categoryId = 'other';
            delete d.budgets[c.id];
            delete d.rollover[c.id];
            for (const plan of Object.values(d.plans)) delete plan.categories[c.id];
          });
        },
      }, icon('trash'))));
  });
  const newName = input({ placeholder: 'New category name', maxlength: 40, class: 'input', style: { maxWidth: '240px' } });
  const add = () => {
    const name = newName.value.trim();
    if (!name) return;
    ctx.update((d) => {
      const id = slugify(name, usedCategoryIds(d));
      d.categories.push({ id, name: name.slice(0, 40), kind: 'want' });
    });
    toast(`Added "${name}".`);
  };
  newName.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
  return card('Categories', 'Rename categories, and mark each as a need or a want (used for the 50/30/20 check and emergency fund).',
    h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
      h('thead', {}, h('tr', {}, h('th', 'Name'), h('th', 'Type'), h('th', { class: 'r' }, 'Used'), h('th', ''))),
      h('tbody', {}, rows))),
    h('div', { class: 'row', style: { marginTop: '12px' } }, newName, h('button', { type: 'button', class: 'btn', onclick: add }, icon('plus'), 'Add category')));
}

function incomeTypesCard(ctx) {
  const { data } = ctx;
  const usage = (id) => data.transactions.filter((t) => t.type === 'income' && t.categoryId === id).length;
  const rows = data.incomeCategories.map((c) => {
    const nameInput = input({ value: c.name, maxlength: 40, class: 'input input-sm', 'aria-label': `Name for ${c.name}` });
    nameInput.addEventListener('change', () => {
      const value = nameInput.value.trim();
      if (!value) { nameInput.value = c.name; return; }
      ctx.update((d) => { const kind = d.incomeCategories.find((x) => x.id === c.id); if (kind) kind.name = value.slice(0, 40); }, { rerender: false });
    });
    return h('tr', {},
      h('td', {}, nameInput),
      h('td', { class: 'r muted small' }, String(usage(c.id))),
      h('td', { class: 'actions' }, c.id === 'income' ? null : h('button', {
        type: 'button',
        class: 'icon-btn',
        'aria-label': `Delete ${c.name}`,
        onclick: async () => {
          const other = data.incomeCategories.find((x) => x.id === 'income')?.name || 'Other income';
          const ok = await confirmDialog({
            title: `Delete "${c.name}"?`,
            message: `Income of this type moves to "${other}".`,
            confirmLabel: 'Delete income type',
            danger: true,
          });
          if (!ok) return;
          ctx.update((d) => {
            d.incomeCategories = d.incomeCategories.filter((x) => x.id !== c.id);
            for (const t of d.transactions) if (t.type === 'income' && t.categoryId === c.id) t.categoryId = 'income';
          });
        },
      }, icon('trash'))));
  });
  const newName = input({ placeholder: 'e.g. Bonus', maxlength: 40, class: 'input', style: { maxWidth: '240px' }, 'aria-label': 'New income type' });
  const add = () => {
    const name = newName.value.trim();
    if (!name) return;
    ctx.update((d) => {
      const id = slugify(name, usedCategoryIds(d), 'in-');
      const at = d.incomeCategories.findIndex((c) => c.id === 'income');
      d.incomeCategories.splice(at < 0 ? d.incomeCategories.length : at, 0, { id, name: name.slice(0, 40) });
    });
    toast(`Added "${name}".`);
  };
  newName.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
  return card('Income types', 'Kinds of one-off income, like Vipps, birthday money or gifts. Your regular pay is set up under Bills & income.',
    h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
      h('thead', {}, h('tr', {}, h('th', 'Name'), h('th', { class: 'r' }, 'Used'), h('th', ''))),
      h('tbody', {}, rows))),
    h('div', { class: 'row', style: { marginTop: '12px' } }, newName, h('button', { type: 'button', class: 'btn', onclick: add }, icon('plus'), 'Add income type')));
}

async function importBackup(ctx) {
  const file = await pickFile('.json,application/json');
  if (!file) return;
  if (file.size > 20 * 1024 * 1024) { toast('That file is too large to be a Budget Vault backup.', 'error'); return; }
  let parsed;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    toast("That file isn't a Budget Vault backup.", 'error');
    return;
  }
  const replace = async (data) => {
    const normalized = normalizeData(data);
    const ok = await confirmDialog({
      title: 'Replace your current data?',
      message: `The backup has ${normalized.transactions.length} transactions, ${normalized.bills.length} bills and ${normalized.debts.length} debts. Everything currently in your vault will be replaced.`,
      confirmLabel: 'Replace my data',
      danger: true,
    });
    if (!ok) return;
    ctx.vault.replaceData(normalized);
    ctx.settingsChanged();
    toast('Backup restored.');
  };
  if (parsed?.format === EXPORT_FORMAT) {
    await replace(parsed.data);
    return;
  }
  if (parsed?.format !== BACKUP_FORMAT || !parsed.row || !parsed.userId) {
    toast("That file isn't a Budget Vault backup.", 'error');
    return;
  }
  const pw = passwordInput({ autocomplete: 'current-password' });
  const error = errorText();
  const submit = h('button', { type: 'submit', class: 'btn btn-primary' }, 'Decrypt backup');
  const form = h('form', { class: 'stack', novalidate: true },
    h('p', { class: 'small muted' }, `Backup from ${String(parsed.createdAt || '').slice(0, 10) || 'an earlier date'}. Enter the master password you used when it was made.`),
    field('Master password at the time of the backup', pw.el),
    error,
    h('div', { class: 'modal-actions' }, h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Cancel'), submit));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(submit, error, async () => {
      const key = await unlockWithPassword(parsed.row, pw.input.value, parsed.userId);
      const data = await decryptData(key, parsed.row.ciphertext, parsed.userId);
      dlg.close();
      await replace(data);
    }, 'Decrypting…')();
  });
  const dlg = modal('Restore encrypted backup', form);
}

/**
 * Bill reminders: notifications the evening before a bill or debt payment is due,
 * and on payday. Turned on per device; the reminders are encrypted for each device.
 */
function remindersCard(ctx) {
  const host = h('div', { class: 'stack' });
  const devices = ctx.data.reminderDevices;
  const body = (...children) => fill(host, children);
  const others = (hereId) => devices.filter((d) => d.id !== hereId);

  async function render() {
    if (ctx.dev) {
      body(h('p', { class: 'small muted' }, 'Reminders need the real server, so they are off in local demo mode.'));
      return;
    }
    const here = await thisDevice();
    const hereOn = Boolean(here && devices.some((d) => d.id === here.id));
    const why = support();
    const otherList = others(here?.id);
    const status = hereOn
      ? h('div', { class: 'row between' },
        h('div', {}, h('div', { class: 'strong' }, 'On for this device'),
          h('div', { class: 'small muted' }, 'The evening before a bill or debt payment is due, and on payday.')),
        h('div', { class: 'row' },
          h('button', { type: 'button', class: 'btn', onclick: busyClick(async () => { await sendTest(ctx.client, devices.find((d) => d.id === here.id)); toast('Test sent. It should arrive in a few seconds.'); }) }, 'Send a test'),
          h('button', { type: 'button', class: 'btn btn-ghost', onclick: busyClick(turnOff) }, 'Turn off')))
      : why === 'ok'
        ? h('div', { class: 'row between' },
          h('div', {}, h('div', { class: 'strong' }, 'Get reminders on this device'),
            h('div', { class: 'small muted' }, 'A notification the evening before a bill or debt payment is due, and on payday.')),
          h('button', { type: 'button', class: 'btn btn-primary', onclick: busyClick(turnOn) }, 'Turn on'))
        : h('div', { class: 'callout info' }, icon('info'), h('div',
          why === 'install'
            ? [h('strong', 'Add Budget Vault to your Home Screen first.'), h('span', ' On iPhone, notifications only work in the app opened from the Home Screen: in Safari tap Share, then Add to Home Screen, and open it from there.')]
            : why === 'blocked'
              ? [h('strong', 'Notifications are blocked for Budget Vault.'), h('span', ' Allow them in your browser or phone settings, then come back here.')]
              : h('span', 'This browser can\'t show notifications from Budget Vault.')));
    body(
      status,
      otherList.length ? h('div', { class: 'stack-sm' },
        h('div', { class: 'small muted' }, 'Also on:'),
        otherList.map((d) => h('div', { class: 'row between' },
          h('span', {}, d.name, d.added ? h('span', { class: 'small muted' }, ` · since ${d.added}`) : null),
          h('button', { type: 'button', class: 'btn btn-sm btn-ghost', onclick: busyClick(() => removeOther(d)) }, 'Remove')))) : null,
      h('p', { class: 'small muted' }, 'Reminders are encrypted on your devices before they reach the server, so it only knows when to send something, not what it says.'));
  }

  function busyClick(fn) {
    return async (e) => {
      const button = e.currentTarget;
      button.disabled = true;
      try {
        await fn();
      } catch (err) {
        toast(err?.message || 'Something went wrong. Try again.', 'error');
      } finally {
        button.disabled = false;
      }
    };
  }

  async function turnOn() {
    const device = await enableHere(ctx.client);
    ctx.update((d) => {
      d.reminderDevices = d.reminderDevices.filter((x) => x.id !== device.id);
      d.reminderDevices.push(device);
    });
    ctx.syncReminders();
    try { await sendTest(ctx.client, device); } catch { /* the reminders still work */ }
    toast('Reminders are on for this device.');
  }

  async function turnOff() {
    const here = await thisDevice();
    await disableHere(ctx.client, here?.id);
    ctx.update((d) => { d.reminderDevices = d.reminderDevices.filter((x) => x.id !== here?.id); });
    ctx.syncReminders();
    toast('Reminders are off for this device.');
  }

  async function removeOther(device) {
    await ctx.client.push.removeDevice(device.id);
    ctx.update((d) => { d.reminderDevices = d.reminderDevices.filter((x) => x.id !== device.id); });
    ctx.syncReminders();
    toast(`Reminders are off for ${device.name}.`);
  }

  render();
  return card('Bill reminders', null, host);
}

export function settingsView(ctx) {
  const { data, user } = ctx;
  const stamp = new Date().toISOString().slice(0, 10);

  const autoLock = select(AUTO_LOCK_CHOICES.map((m) => [String(m), `${m} minutes`]), String(data.settings.autoLockMinutes), { style: { width: 'auto' } });
  autoLock.addEventListener('change', () => {
    ctx.update((d) => { d.settings.autoLockMinutes = Number(autoLock.value); }, { rerender: false });
    toast('Auto-lock updated.');
  });
  const currency = currencySelect(ctx);
  const numberStyle = select(NUMBER_STYLES, data.settings.locale, { style: { width: 'auto' }, 'aria-label': 'Number format' });
  numberStyle.addEventListener('change', () => {
    ctx.update((d) => { d.settings.locale = numberStyle.value; }, { rerender: false });
    ctx.settingsChanged();
  });

  const security = card('Security', null,
    h('div', { class: 'stack' },
      h('div', { class: 'row between' },
        h('div', {}, h('div', { class: 'strong' }, 'Auto-lock'), h('div', { class: 'small muted' }, 'Lock the vault after this long without activity.')),
        autoLock),
      h('div', { class: 'row between' },
        h('div', {}, h('div', { class: 'strong' }, 'Master password'), h('div', { class: 'small muted' }, 'Encrypts your data. Never sent anywhere.')),
        h('button', { type: 'button', class: 'btn', onclick: () => changePasswordDialog(ctx) }, 'Change')),
      h('div', { class: 'row between' },
        h('div', {}, h('div', { class: 'strong' }, 'Recovery key'), h('div', { class: 'small muted' }, 'Lets you reset a forgotten master password.')),
        h('button', { type: 'button', class: 'btn', onclick: () => recoveryKeyDialog(ctx) }, 'Create new key')),
      h('div', { class: 'row between' },
        h('div', {}, h('div', { class: 'strong' }, 'Lock now'), h('div', { class: 'small muted' }, 'Clears your data and keys from this browser\'s memory.')),
        h('button', { type: 'button', class: 'btn', onclick: () => ctx.lock() }, icon('lock'), 'Lock'))));

  const account = card('Account', null,
    h('div', { class: 'stack' },
      h('p', {}, 'Signed in as ', h('strong', user.email), '.'),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn', onclick: () => ctx.signOut('local') }, icon('logout'), 'Sign out'),
        h('button', { type: 'button', class: 'btn', onclick: () => ctx.signOut('global') }, 'Sign out on all devices'))));

  const preferences = card('Preferences', null,
    h('div', { class: 'stack' },
      h('div', { class: 'row between' },
        h('div', {}, h('div', { class: 'strong' }, 'Currency'),
          h('div', { class: 'small muted' }, `Shown as ${money(123456)}. Changing it relabels amounts; it doesn't convert them.`)),
        currency),
      h('div', { class: 'row between' },
        h('div', {}, h('div', { class: 'strong' }, 'Number format'), h('div', { class: 'small muted' }, 'How amounts and decimals are written.')),
        numberStyle),
      h('div', { class: 'row between' },
        h('div', {}, h('div', { class: 'strong' }, 'Appearance'), h('div', { class: 'small muted' }, 'Saved on this device only.')),
        segmented('theme', [['system', 'Auto'], ['light', 'Light'], ['dark', 'Dark']], ctx.getTheme(), (v) => ctx.setTheme(v)))));

  const reminders = remindersCard(ctx);

  const backups = card('Backups & exports', 'Keep a copy of your data outside the app.',
    h('div', { class: 'stack' },
      h('div', { class: 'row between' },
        h('div', {}, h('div', { class: 'strong' }, 'Encrypted backup'), h('div', { class: 'small muted' }, 'Safe to store anywhere. Restoring it needs your current master password.')),
        h('button', {
          type: 'button',
          class: 'btn',
          onclick: async () => {
            try { await ctx.vault.flush(); } catch { /* back up the last saved copy */ }
            const row = ctx.vault.row;
            downloadFile(`budget-vault-backup-${stamp}.json`, JSON.stringify({
              format: BACKUP_FORMAT,
              version: 1,
              createdAt: new Date().toISOString(),
              userId: user.id,
              row: { kdf: row.kdf, wrapped_key: row.wrapped_key, ciphertext: row.ciphertext },
            }), 'application/json');
            toast('Encrypted backup downloaded.');
          },
        }, icon('download'), 'Download')),
      h('div', { class: 'row between' },
        h('div', {}, h('div', { class: 'strong' }, 'Readable export (JSON)'), h('div', { class: 'small muted' }, 'Not encrypted - anyone with the file can read it.')),
        h('button', {
          type: 'button',
          class: 'btn',
          onclick: async () => {
            const ok = await confirmDialog({
              title: 'Download unencrypted data?',
              message: 'This file contains all of your budget data in plain text. Store it somewhere private and delete it when you no longer need it.',
              confirmLabel: 'Download',
            });
            if (ok) downloadFile(`budget-vault-export-${stamp}.json`, JSON.stringify({ format: EXPORT_FORMAT, version: 1, data }, null, 2), 'application/json');
          },
        }, icon('download'), 'Download')),
      h('div', { class: 'row between' },
        h('div', {}, h('div', { class: 'strong' }, 'Restore from a backup'), h('div', { class: 'small muted' }, 'Accepts encrypted backups and readable exports.')),
        h('button', { type: 'button', class: 'btn', onclick: () => importBackup(ctx) }, icon('upload'), 'Restore…'))));

  const deleteAccount = async () => {
    const pw = passwordInput({ autocomplete: 'current-password' });
    const confirmText = input({ autocomplete: 'off', 'aria-label': 'Type DELETE to confirm' });
    const error = errorText();
    const submit = h('button', { type: 'submit', class: 'btn btn-danger-solid' }, 'Delete my account forever');
    const form = h('form', { class: 'stack', novalidate: true },
      callout('danger', 'This cannot be undone', 'Your account, your encrypted vault and every login session are permanently deleted from the server. Download a backup first if you might want your data later.'),
      field('Master password', pw.el),
      field('Type DELETE to confirm', confirmText),
      error,
      h('div', { class: 'modal-actions' }, h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Cancel'), submit));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      busy(submit, error, async () => {
        if (confirmText.value.trim() !== 'DELETE') throw new Error('Type DELETE to confirm.');
        await verifyPassword(ctx.vault.row, pw.input.value, user.id);
        await ctx.client.deleteAccount();
        dlg.close();
        ctx.accountDeleted();
      }, 'Deleting…')();
    });
    const dlg = modal('Delete account', form);
  };

  const eraseData = async () => {
    const ok = await confirmDialog({
      title: 'Erase all budget data?',
      message: 'Every transaction, bill, debt, goal and plan is erased. Your account, master password and recovery key stay the same.',
      confirmLabel: 'Erase everything',
      danger: true,
      typeToConfirm: 'ERASE',
    });
    if (!ok) return;
    const fresh = createEmptyData();
    fresh.settings = { ...data.settings };
    ctx.vault.replaceData(fresh);
    ctx.rerender();
    toast('All budget data erased.');
  };

  const danger = card('Danger zone', null,
    h('div', { class: 'stack' },
      h('div', { class: 'row between' },
        h('div', {}, h('div', { class: 'strong' }, 'Delete all transactions'), h('div', { class: 'small muted' }, 'Keeps bills, debts, goals and plans.')),
        h('button', { type: 'button', class: 'btn btn-danger', onclick: () => deleteAllTransactions(ctx), disabled: data.transactions.length === 0 }, 'Delete transactions')),
      h('div', { class: 'row between' },
        h('div', {}, h('div', { class: 'strong' }, 'Erase all data'), h('div', { class: 'small muted' }, 'Start over with the same account.')),
        h('button', { type: 'button', class: 'btn btn-danger', onclick: eraseData }, 'Erase data')),
      h('div', { class: 'row between' },
        h('div', {}, h('div', { class: 'strong' }, 'Delete account'), h('div', { class: 'small muted' }, 'Removes your account and all data from the server.')),
        h('button', { type: 'button', class: 'btn btn-danger-solid', onclick: deleteAccount }, 'Delete account'))));

  const about = card('How your data is protected', null,
    h('ul', { class: 'stack-sm', style: { margin: 0, paddingLeft: '18px' } },
      h('li', 'Your budget is encrypted in this browser with AES-256-GCM before it is saved. The server stores only scrambled data.'),
      h('li', 'The encryption key is protected by your master password (PBKDF2-SHA256, 600,000 rounds) and by your recovery key. Neither ever leaves this device.'),
      h('li', 'Signing in needs a one-time link sent to your email (it only works in the browser that asked for it); your vault also needs your master password, so someone with only your email can\'t read your data.'),
      h('li', 'No ads, trackers, analytics or third-party scripts. The app auto-locks when you step away.')));

  return h('div', { class: 'stack-lg' }, account, security, preferences, reminders, categoriesCard(ctx), incomeTypesCard(ctx), backups, about, danger);
}

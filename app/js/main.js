// App controller: sign-in -> unlock -> the app, plus routing, auto-lock, saving and
// keeping in step with the person's other devices.

import config from '../config.js';
import { h, fill, icon, toast, confirmDialog } from './dom.js';
import { createClient, parseSignInInput } from './supabase.js';
import { createVaultKeys, encryptData, rewrapWithNewPassword, unlockWithPassword } from './crypto.js';
import { createEmptyData, normalizeData } from './store.js';
import { detectCurrency, monthLabel, setMoneyFormat, today } from './format.js';
import { addMonths, monthOf } from './finance.js';
import { hideTip } from './charts.js';
import { createVaultSession, openVaultData } from './vault.js';
import { createDeviceStore } from './device.js';
import { enableOffline } from './offline.js';
import { syncReminders } from './reminders.js';
import * as auth from './views/auth.js';
import { dashboardView } from './views/dashboard.js';
import { transactionsView, transactionDialog } from './views/transactions.js';
import { recurringView } from './views/recurring.js';
import { budgetsView } from './views/budgets.js';
import { debtsView } from './views/debts.js';
import { payoffView } from './views/payoff.js';
import { goalsView } from './views/goals.js';
import { reportsView } from './views/reports.js';
import { planView } from './views/plan.js';
import { nextMonthView } from './views/nextmonth.js';
import { eventsView } from './views/events.js';
import { networthView } from './views/networth.js';
import { settingsView } from './views/settings.js';

const root = document.getElementById('app');

// GitHub Pages can't send a frame-ancestors header, so refuse to run inside
// another site's frame (clickjacking protection).
if (window.top !== window.self) {
  root.replaceChildren(h('p', { class: 'boot' }, 'For your security, Budget Vault cannot be shown inside another page.'));
  throw new Error('Budget Vault refuses to run inside a frame.');
}

const ROUTES = [
  { id: 'dashboard', title: 'Dashboard', icon: 'home', view: dashboardView, month: true },
  { id: 'transactions', title: 'Transactions', icon: 'list', view: transactionsView, month: true },
  { id: 'recurring', title: 'Bills & income', icon: 'repeat', view: recurringView },
  { id: 'budgets', title: 'Budgets', icon: 'pie', view: budgetsView, month: true },
  { section: 'Debt' },
  { id: 'debts', title: 'Debts', icon: 'card', view: debtsView },
  { id: 'payoff', title: 'Payoff plan', icon: 'trend', view: payoffView },
  { section: 'Plan ahead' },
  { id: 'goals', title: 'Savings goals', icon: 'target', view: goalsView },
  { id: 'events', title: 'Trips & holidays', icon: 'plane', view: eventsView },
  { id: 'nextmonth', title: 'Next-month forecast', icon: 'sparkle', view: nextMonthView },
  { id: 'plan', title: 'Next-year forecast', icon: 'calendar', view: planView },
  { id: 'reports', title: 'Reports & health', icon: 'bar', view: reportsView },
  { id: 'networth', title: 'Net worth', icon: 'wallet', view: networthView },
  { section: 'Account' },
  { id: 'settings', title: 'Settings', icon: 'sliders', view: settingsView },
];

// On phones these sit in a tab bar at the bottom; "More" opens the full menu.
const TABS = ['dashboard', 'transactions', 'budgets', 'debts'];

const state = {
  client: null,
  vault: null,
  userId: null, // whose vault is open, or being opened
  els: null,
  month: monthOf(today()),
  lastActivity: Date.now(),
  idleTimer: null,
  lastSync: 0,
  remoteWaiting: false, // newer data arrived during an edit; shown when the edit ends
  syncWaiting: false, // a check ran during an edit, so newer data may still be waiting
  device: createDeviceStore(), // this device's encrypted copy, for offline use (see device.js)
};

const OFFLINE_NOTICE = "No connection right now, so your budget opens from the copy on this device. Changes upload when you're back online.";
const OPEN_WAIT = 8_000; // with a copy on this device, a weak connection doesn't block opening

// ---------- Theme (a per-device display preference, not vault data) ----------

export function getTheme() {
  try { return localStorage.getItem('bv.theme') || 'system'; } catch { return 'system'; }
}
export function setTheme(theme) {
  try {
    if (theme === 'system') localStorage.removeItem('bv.theme');
    else localStorage.setItem('bv.theme', theme);
  } catch { /* storage blocked */ }
  applyTheme();
}
function applyTheme() {
  const theme = getTheme();
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
}

// ---------- Startup ----------

async function start() {
  applyTheme();
  if (!config.supabaseUrl || !config.supabasePublishableKey) {
    auth.renderNotConfigured(root);
    return;
  }
  state.client = createClient({ url: config.supabaseUrl, key: config.supabasePublishableKey });
  state.client.onSignedOut(async () => {
    if (!state.els && !state.vault) return;
    const userId = state.userId;
    // Changes not uploaded yet stay (encrypted) on this device for the next sign-in.
    if (state.vault?.hasUnsaved) await state.vault.flush().catch(() => {});
    teardown();
    await forgetDeviceCopy(userId, { keepUnsaved: true });
    showSignIn('Your session ended. Please sign in again.');
  });
  if (await completeLinkSignIn()) return;
  if (state.client.user) loadVault();
  else showSignIn();
}

/**
 * Finishes signing in when the app is opened from an emailed link. The one-time
 * code (or tokens) are removed from the address bar and history immediately.
 */
async function completeLinkSignIn() {
  const query = new URLSearchParams(location.search);
  const fragment = new URLSearchParams(location.hash.startsWith('#') && !location.hash.startsWith('#/') ? location.hash.slice(1) : '');
  const code = query.get('code');
  const tokens = fragment.get('access_token') ? Object.fromEntries(fragment) : null;
  const error = query.get('error_description') || fragment.get('error_description') || query.get('error') || fragment.get('error');
  if (!code && !tokens && !error) return false;
  history.replaceState(null, '', location.pathname);
  if (error) {
    showSignIn(/expired|invalid/i.test(error)
      ? 'That sign-in link has expired or was already used. Request a new one below.'
      : `Sign-in didn't complete (${error}). Please try again.`);
    return true;
  }
  auth.renderLoading(root, 'Signing you in…');
  try {
    if (code) await state.client.exchangeLinkCode(code);
    else await state.client.adoptLinkTokens(tokens);
    loadVault();
  } catch (err) {
    // Opened in a browser that didn't ask for this link (on iPhone, links from the
    // Home Screen app open in Safari): show the code so it can be pasted back there.
    // Only something shaped like a real code is shown, so a crafted link can't put
    // its own text on this page.
    if (err.code === 'pkce_missing' && parseSignInInput(code)?.kind === 'link') {
      auth.renderLinkHandoff(root, { code, onSignInHere: () => showSignIn() });
    } else {
      showSignIn(err.message);
    }
  }
  return true;
}

function showSignIn(notice) {
  auth.renderSignIn(root, {
    notice,
    dev: config.dev === true,
    sendCode: (email, remember) => state.client.sendCode(email, { remember, redirectTo: `${location.origin}${location.pathname}` }),
    verifyCode: (email, code, remember) => state.client.verifyCode(email, code, { remember }),
    exchangeLinkCode: (code) => state.client.exchangeLinkCode(code),
    onSignedIn: () => loadVault(),
  });
}

async function loadVault(notice) {
  const user = state.client.user;
  if (!user) { // the session ended meanwhile, e.g. "Try again" after it was refused
    showSignIn('Please sign in again.');
    return;
  }
  auth.renderLoading(root, 'Opening your vault…');
  const userId = user.id;
  state.userId = userId;
  const record = await state.device.get(userId);
  try {
    const latest = state.client.vaults.get();
    const row = await (record?.row ? withinTime(latest, OPEN_WAIT) : latest);
    if (row) {
      showUnlock(row, notice);
    } else {
      await forgetDeviceCopy(userId); // its vault no longer exists
      showCreateVault();
    }
  } catch (err) {
    if (err.status === 401 || err.code === 'signed_out' || !state.client.user) {
      // The session ended (it expired, or was signed out on another device). As with
      // any forced sign-out, this device's copy stays only if it holds unsaved changes.
      await forgetDeviceCopy(userId, { keepUnsaved: true });
      showSignIn('Please sign in again.');
      return;
    }
    // No connection (or a very slow one): open the copy kept on this device, if any.
    if ((err.code === 'network' || err.code === 'timeout') && record?.row) {
      showUnlock(record.row, notice, { offline: true });
      return;
    }
    auth.renderProblem(root, { message: err.message, onRetry: () => loadVault(notice), onSignOut: () => signOut() });
  }
}

function withinTime(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(Object.assign(new Error('The server is taking too long to answer.'), { code: 'timeout' }));
    }, ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (err) => { clearTimeout(timer); reject(err); },
    );
  });
}

/**
 * Removes this device's copy of a vault. With keepUnsaved, a copy that still holds
 * changes not uploaded yet is kept, so they upload after the next sign-in.
 */
async function forgetDeviceCopy(userId, { keepUnsaved = false } = {}) {
  if (!userId) return;
  try {
    if (keepUnsaved && (await state.device.get(userId))?.pending) return;
    await state.device.delete(userId);
  } catch { /* nothing kept */ }
}

function showCreateVault() {
  const userId = state.client.user.id;
  auth.renderCreateVault(root, {
    email: state.client.user.email,
    onCreate: async (password) => {
      const keys = await createVaultKeys(password, userId);
      const data = createEmptyData();
      data.settings.currency = detectCurrency();
      const ciphertext = await encryptData(keys.vaultKey, data, userId);
      const row = await state.client.vaults.create({
        kdf: keys.kdf,
        wrapped_key: keys.wrappedKey,
        recovery_wrapped_key: keys.recoveryWrappedKey,
        ciphertext,
      });
      auth.renderRecoveryKey(root, {
        recoveryKey: keys.recoveryKey,
        email: state.client.user.email,
        onDone: () => enterApp(row, keys.vaultKey, { synced: normalizeData(data), data: normalizeData(data) }),
      });
    },
    onSignOut: () => signOut(),
  });
}

function showUnlock(row, notice, { offline = false } = {}) {
  const userId = state.client.user.id;
  auth.renderUnlock(root, {
    email: state.client.user.email,
    notice: offline ? [notice, OFFLINE_NOTICE].filter(Boolean).join(' ') : notice,
    onUnlock: async (password) => {
      const vaultKey = await unlockWithPassword(row, password, userId);
      // Folds in changes this device hadn't uploaded yet, merged with newer saves.
      const opened = await openVaultData({ vaultKey, userId, row, record: await state.device.get(userId) });
      enterApp(row, vaultKey, opened);
    },
    onForgot: () => showRecover(row),
    onSignOut: () => signOut(),
  });
}

function showRecover(row) {
  const userId = state.client.user.id;
  auth.renderRecover(root, {
    onRecover: async (recoveryKey, newPassword) => {
      // Start from the newest copy, so another device's latest save isn't overwritten.
      const latest = await state.client.vaults.get();
      if (!latest) {
        loadVault();
        return;
      }
      const { kdf, wrappedKey, vaultKey } = await rewrapWithNewPassword(latest, userId, { recoveryKey }, newPassword);
      const updated = await state.client.vaults.update(latest, { kdf, wrapped_key: wrappedKey });
      const opened = await openVaultData({ vaultKey, userId, row: updated, record: await state.device.get(userId) });
      toast('Your master password was reset.');
      enterApp(updated, vaultKey, opened);
    },
    onErase: async () => {
      await state.client.vaults.remove();
      await forgetDeviceCopy(userId);
      showCreateVault();
    },
    onBack: () => showUnlock(row),
  });
}

// ---------- The unlocked app ----------

function enterApp(row, vaultKey, { synced, data, dirty = false }) {
  const session = createVaultSession({
    client: state.client,
    userId: state.client.user.id,
    vaultKey,
    row,
    synced,
    data,
    dirty,
    device: state.device,
    keepCopy: state.client.remember, // kept between visits only on a remembered device
    onStatus: (saveState, info) => {
      if (state.vault !== session) return;
      setSaveStatus(saveState, info);
      if (saveState === 'saved') reminderSync();
    },
    onRemoteChange: () => { if (state.vault === session) { remoteChanged(); reminderSync(); } },
    onGone: (reason) => { if (state.vault === session) vaultGone(reason); },
    isBusy: isEditing,
  });
  state.vault = session;
  state.remoteWaiting = false;
  setMoneyFormat(session.data.settings);
  state.month = monthOf(today());
  state.lastActivity = Date.now();
  clearInterval(state.idleTimer);
  state.idleTimer = setInterval(tick, 15_000);
  buildShell();
  if (dirty) setSaveStatus('pending', { unsaved: true });
  if (!currentRouteId()) history.replaceState(null, '', '#/dashboard');
  render();
  syncNow({ force: true }); // anything saved elsewhere since this copy was read
  reminderSync({ force: true });
}

// ---------- Bill reminders ----------
// After each save (and change from another device), the server's reminders are
// brought up to date for every device that has them on (see reminders.js).

let reminderTimer = null;
let reminderForce = false;
function reminderSync({ force = false } = {}) {
  reminderForce ||= force;
  clearTimeout(reminderTimer);
  reminderTimer = setTimeout(async () => {
    const session = state.vault;
    if (!session || config.dev === true || !session.data.reminderDevices?.length || navigator.onLine === false) return;
    const forced = reminderForce;
    reminderForce = false;
    try {
      const { missing } = await syncReminders(state.client, session.data, { force: forced });
      if (missing.length && state.vault === session) {
        // Turned off or unsubscribed elsewhere: forget those devices.
        session.update((d) => { d.reminderDevices = d.reminderDevices.filter((x) => !missing.includes(x.id)); });
      }
    } catch (err) {
      console.warn("Couldn't update bill reminders:", err?.message || err);
    }
  }, 2500);
}

function currentRouteId() {
  const id = location.hash.replace(/^#\/?/, '').split(/[?/]/)[0];
  return ROUTES.some((r) => r.id === id) ? id : null;
}

function buildShell() {
  const closeNav = (restoreFocus = false) => {
    if (!shell.classList.contains('nav-open')) return;
    shell.classList.remove('nav-open');
    more.setAttribute('aria-expanded', 'false');
    if (restoreFocus) more.focus();
  };
  const openNav = () => {
    shell.classList.add('nav-open');
    more.setAttribute('aria-expanded', 'true');
    (shell.querySelector('.nav a[aria-current="page"]') || shell.querySelector('.nav a'))?.focus();
  };
  const links = ROUTES.map((r) => (r.section
    ? h('div', { class: 'nav-section' }, r.section)
    : h('a', { href: `#/${r.id}`, dataset: { route: r.id }, onclick: () => closeNav() }, icon(r.icon), r.title)));
  const tabLinks = TABS.map((id) => {
    const r = ROUTES.find((route) => route.id === id);
    return h('a', { href: `#/${id}`, dataset: { route: id } }, icon(r.icon), h('span', r.title));
  });
  const more = h('button', { type: 'button', 'aria-expanded': 'false', 'aria-controls': 'main-menu', onclick: openNav },
    icon('menu'), h('span', 'More'));
  const title = h('h1');
  const monthSwitch = h('div', { class: 'month-switch' });
  const status = h('span', { class: 'save-status', role: 'status', 'aria-live': 'polite' }, h('span', { class: 'dot' }), SAVE_LABELS.saved);
  // On phones the sidebar (and its save status) is tucked away, so being offline or
  // unable to save also shows in the top bar. Tapping it explains.
  const badge = h('button', { type: 'button', class: 'status-badge', hidden: true, onclick: () => toast(badge.title) });
  const page = h('main', { class: 'page', id: 'page', tabindex: '-1' });
  const shell = h('div', { class: 'shell', onkeydown: (e) => { if (e.key === 'Escape') closeNav(true); } },
    h('aside', { class: 'sidebar', id: 'main-menu', 'aria-label': 'Navigation' },
      h('a', { class: 'brand', href: '#/dashboard', onclick: () => closeNav() }, h('img', { src: 'icon.svg', alt: '' }), 'Budget Vault'),
      h('nav', { class: 'nav', 'aria-label': 'Main' }, links),
      h('div', { class: 'sidebar-foot' },
        h('div', { class: 'sidebar-user' }, state.client.user.email),
        status,
        h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => lock() }, icon('lock'), 'Lock now'),
        h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => signOut() }, icon('logout'), 'Sign out'))),
    h('div', { class: 'scrim', onclick: () => closeNav(true) }),
    h('div', { class: 'main' },
      h('header', { class: 'topbar' },
        title,
        badge,
        h('div', { class: 'spacer' }),
        monthSwitch),
      config.dev ? h('div', { class: 'callout warning dev-callout' },
        icon('info'), h('div', h('strong', 'Local demo mode'), 'Data is stored by the local test server on this computer, and sign-in codes are shown on screen instead of emailed.')) : null,
      page),
    h('nav', { class: 'tabbar', 'aria-label': 'Shortcuts' }, tabLinks, more),
    // On phones: add an expense from any page, one thumb-tap away.
    h('button', { type: 'button', class: 'fab', 'aria-label': 'Add expense', title: 'Add expense', onclick: () => transactionDialog(context()) }, icon('plus')));
  state.els = { shell, title, monthSwitch, status, badge, page, links: [...links, ...tabLinks], more };
  root.replaceChildren(shell);
}

function renderMonthSwitch(show) {
  const el = state.els.monthSwitch;
  if (!show) {
    el.replaceChildren();
    return;
  }
  const current = monthOf(today());
  fill(el,
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Previous month', onclick: () => setMonth(addMonths(state.month, -1)) }, icon('left')),
    h('span', { class: 'label', 'aria-live': 'polite' }, monthLabel(state.month)),
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Next month', onclick: () => setMonth(addMonths(state.month, 1)) }, icon('right')),
    state.month !== current
      ? h('button', { type: 'button', class: 'btn btn-sm', onclick: () => setMonth(current) }, 'This month')
      : null,
  );
}

function setMonth(key) {
  state.month = key;
  render({ keepScroll: true });
}

function render({ keepScroll = false } = {}) {
  if (!state.vault || !state.els) return;
  hideTip();
  const id = currentRouteId() || 'dashboard';
  const routeDef = ROUTES.find((r) => r.id === id);
  state.els.title.textContent = routeDef.title;
  document.title = `${routeDef.title} · Budget Vault`;
  for (const link of state.els.links) {
    if (link.dataset?.route) {
      if (link.dataset.route === id) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
  }
  state.els.more.classList.toggle('active', !TABS.includes(id));
  renderMonthSwitch(Boolean(routeDef.month));
  let content;
  try {
    content = routeDef.view(context());
  } catch (err) {
    console.error(err);
    content = h('div', { class: 'callout danger' }, icon('alert'),
      h('div', h('strong', 'This page hit a problem'), err.message || String(err)));
  }
  const y = window.scrollY;
  state.els.page.replaceChildren(content);
  window.scrollTo(0, keepScroll ? y : 0);
}

function context() {
  return {
    // Live: newer data merged in from another device replaces the vault's data object.
    get data() { return state.vault?.data; },
    today: today(),
    month: state.month,
    user: state.client.user,
    client: state.client,
    vault: state.vault,
    setMonth,
    go: (id) => { location.hash = `#/${id}`; },
    update(mutator, { rerender = true } = {}) {
      if (!state.vault) return; // locked while a dialog was finishing
      state.vault.update(mutator);
      if (rerender) render({ keepScroll: true });
    },
    rerender: () => render({ keepScroll: true }),
    settingsChanged() {
      setMoneyFormat(state.vault.data.settings);
      render({ keepScroll: true });
    },
    lock: (notice) => lock(notice),
    signOut: (scope) => signOut(scope),
    dev: config.dev === true,
    syncReminders: () => reminderSync({ force: true }),
    accountDeleted: () => {
      const userId = state.userId;
      teardown();
      forgetDeviceCopy(userId);
      showSignIn('Your account and all of its data were permanently deleted.');
    },
    vaultErased: () => {
      const userId = state.userId;
      teardown();
      forgetDeviceCopy(userId);
      showCreateVault();
    },
    getTheme,
    setTheme,
  };
}

// ---------- Saving status ----------

const SAVE_LABELS = {
  saved: 'Saved · encrypted',
  pending: 'Unsaved changes…',
  saving: 'Saving…',
  error: 'Not saved yet - retrying',
};

function statusLabel(saveState, { unsaved, kept }) {
  if (saveState !== 'offline') return SAVE_LABELS[saveState] || '';
  if (!unsaved) return 'Offline';
  return kept ? 'Offline · changes kept on this device' : 'Offline · not saved yet';
}

function setSaveStatus(saveState, info = {}) {
  const els = state.els;
  if (!els) return;
  const label = statusLabel(saveState, info);
  els.status.className = `save-status ${saveState}`;
  els.status.replaceChildren(h('span', { class: 'dot' }), label);
  if (info.error && saveState === 'error') els.status.title = info.error.message;
  else els.status.removeAttribute('title');

  const badge = { offline: 'Offline', error: 'Not saved' }[saveState];
  els.badge.hidden = !badge;
  if (badge) {
    els.badge.className = `status-badge ${saveState}`;
    els.badge.replaceChildren(h('span', { class: 'dot' }), badge);
    els.badge.title = label;
    els.badge.setAttribute('aria-label', label);
  }
  if (saveState === 'saved' && info.cameBack) toast('Back online. Your changes are uploaded.');
}

// ---------- Keeping in step with the other device ----------

/** Checks for a newer copy saved on another device (a tiny request when nothing changed). */
function syncNow({ force = false } = {}) {
  const session = state.vault;
  if (!session || (!force && Date.now() - state.lastSync < 2_000)) return;
  state.lastSync = Date.now();
  if (isEditing()) state.syncWaiting = true; // newer data, if any, waits for the edit to end
  session.sync().catch(() => { /* shown by the save status; tried again on the next check */ });
}

/** True mid-edit: newer data then waits instead of redrawing the page under the user. */
function isEditing() {
  if (document.querySelector('dialog[open]')) return true;
  const el = document.activeElement;
  return Boolean(el && state.els?.page.contains(el) && el.matches('input, select, textarea'));
}

function remoteChanged() {
  if (isEditing()) {
    state.remoteWaiting = true;
    return;
  }
  state.remoteWaiting = false;
  setMoneyFormat(state.vault.data.settings);
  render({ keepScroll: true });
  toast('Updated from your other device.');
}

function editingMayHaveEnded() {
  if (!state.vault || isEditing()) return;
  if (state.remoteWaiting) remoteChanged();
  if (state.syncWaiting) {
    state.syncWaiting = false;
    syncNow({ force: true }); // a check waited for this edit
  }
}

/** The vault was deleted, or started over with a new key, on another device. */
function vaultGone(reason) {
  const lost = state.vault?.hasUnsaved;
  const userId = state.userId;
  teardown();
  forgetDeviceCopy(userId);
  const what = reason === 'deleted' ? 'Your vault was deleted on another device.' : 'Your vault was replaced on another device.';
  loadVault(lost ? `${what} Changes made here that hadn't been uploaded couldn't be kept.` : what);
}

// ---------- Locking, idle timeout, signing out ----------

for (const evt of ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll']) {
  window.addEventListener(evt, () => { state.lastActivity = Date.now(); }, { passive: true, capture: true });
}
document.addEventListener('visibilitychange', () => {
  if (!state.vault) return;
  if (document.visibilityState === 'hidden') {
    state.vault.flush().catch(() => {});
  } else {
    checkIdle();
    syncNow(); // back in the app: pick up what the other device saved meanwhile
  }
});
window.addEventListener('focus', () => syncNow());
window.addEventListener('online', () => syncNow({ force: true }));
window.addEventListener('pageshow', (e) => {
  if (!e.persisted || !state.vault) return;
  checkIdle();
  syncNow({ force: true });
});
// When an edit ends, show what arrived from the other device while it was open.
document.addEventListener('modal-closed', () => setTimeout(editingMayHaveEnded, 0));
document.addEventListener('focusout', () => setTimeout(editingMayHaveEnded, 0));
window.addEventListener('beforeunload', (e) => {
  // Changes kept (encrypted) on this device upload next time, so leaving is safe then.
  if (state.vault?.unsavedAtRisk) {
    e.preventDefault();
    e.returnValue = '';
  }
});
window.addEventListener('hashchange', () => render());
// On a keyboard, N (or +) adds a transaction from any page.
document.addEventListener('keydown', (e) => {
  if (!state.vault || !state.els || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
  if ((e.key !== 'n' && e.key !== 'N' && e.key !== '+') || isEditing()) return;
  const el = document.activeElement;
  if (el && el.matches('input, select, textarea, [contenteditable]')) return;
  e.preventDefault();
  transactionDialog(context());
});

function checkIdle() {
  if (!state.vault) return;
  const minutes = state.vault.data?.settings.autoLockMinutes || 15;
  if (Date.now() - state.lastActivity > minutes * 60_000) lock('Locked after inactivity.');
}

// Every 15 seconds while unlocked: auto-lock, then a check for the other device's changes.
function tick() {
  checkIdle();
  if (!state.vault || document.visibilityState !== 'visible') return;
  editingMayHaveEnded();
  syncNow();
}

function closeOverlays() {
  hideTip();
  for (const d of document.querySelectorAll('dialog')) {
    if (typeof d.closeNow === 'function') d.closeNow();
    else d.remove();
  }
  document.querySelector('.toasts')?.replaceChildren();
}

function teardown() {
  clearInterval(state.idleTimer);
  closeOverlays();
  state.vault?.lock();
  state.vault = null;
  state.els = null;
  state.remoteWaiting = false;
  state.syncWaiting = false;
}

async function lock(notice = 'Your vault is locked.') {
  const session = state.vault;
  if (!session) return;
  // What can't be uploaded now is kept (encrypted) on this device by the save attempt.
  if (session.hasUnsaved) await session.flush().catch(() => {});
  if (state.vault !== session) return; // already locked or signed out meanwhile
  const unsaved = session.hasUnsaved;
  const lastRow = session.row;
  teardown();
  if (unsaved) notice = `${notice} Some changes haven't been uploaded yet. They're kept on this device and upload after you unlock.`;
  let row = lastRow;
  let offline = false;
  try {
    row = (await state.client.vaults.get()) || lastRow;
  } catch (err) {
    offline = err.code === 'network';
  }
  showUnlock(row, notice, { offline });
}

async function signOut(scope = 'local') {
  const session = state.vault;
  const userId = state.userId;
  if (session?.hasUnsaved) await session.flush().catch(() => {});
  if (state.vault !== session) return; // locked or signed out meanwhile
  // Signing out removes this device's copy, so say so if it holds changes not uploaded yet.
  const unsaved = session ? session.hasUnsaved : Boolean(userId && (await state.device.get(userId))?.pending);
  if (unsaved) {
    const ok = await confirmDialog({
      title: 'Sign out and lose unsaved changes?',
      message: "Some changes on this device haven't been uploaded yet, and signing out deletes them. To keep them, cancel and open Budget Vault again when you're online.",
      confirmLabel: 'Sign out anyway',
      danger: true,
    });
    if (!ok || state.vault !== session) return;
  }
  teardown();
  await forgetDeviceCopy(userId);
  if (state.client) await state.client.signOut(scope);
  showSignIn(scope === 'global' ? 'Signed out on every device.' : 'You are signed out.');
}

start();
// Offline use is set up once the page has loaded, so it never slows the first screen.
if (document.readyState === 'complete') enableOffline();
else window.addEventListener('load', () => { enableOffline(); }, { once: true });

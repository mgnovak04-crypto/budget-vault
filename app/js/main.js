// App controller: sign-in -> unlock -> the app, plus routing, auto-lock and saving.

import config from '../config.js';
import { h, fill, icon, modal, toast } from './dom.js';
import { createClient, parseSignInInput } from './supabase.js';
import { createVaultKeys, decryptData, encryptData, rewrapWithNewPassword, unlockWithPassword } from './crypto.js';
import { createEmptyData, normalizeData } from './store.js';
import { detectCurrency, monthLabel, setMoneyFormat, today } from './format.js';
import { addMonths, monthOf } from './finance.js';
import { hideTip } from './charts.js';
import { createVaultSession } from './vault.js';
import * as auth from './views/auth.js';
import { dashboardView } from './views/dashboard.js';
import { transactionsView } from './views/transactions.js';
import { recurringView } from './views/recurring.js';
import { budgetsView } from './views/budgets.js';
import { debtsView } from './views/debts.js';
import { payoffView } from './views/payoff.js';
import { goalsView } from './views/goals.js';
import { reportsView } from './views/reports.js';
import { planView } from './views/plan.js';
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
  els: null,
  month: monthOf(today()),
  lastActivity: Date.now(),
  idleTimer: null,
  pending: null, // { userId, ciphertext } - unsaved changes sealed at lock time
};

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
  state.client.onSignedOut(() => {
    if (!state.els && !state.vault) return;
    teardown();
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
  auth.renderLoading(root, 'Opening your vault…');
  try {
    const row = await state.client.vaults.get();
    if (row) showUnlock(row, notice);
    else showCreateVault();
  } catch (err) {
    if (err.status === 401 || err.code === 'signed_out') {
      showSignIn('Please sign in again.');
      return;
    }
    auth.renderProblem(root, { message: err.message, onRetry: () => loadVault(notice), onSignOut: () => signOut() });
  }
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
        onDone: () => enterApp(row, keys.vaultKey, data),
      });
    },
    onSignOut: () => signOut(),
  });
}

function showUnlock(row, notice) {
  const userId = state.client.user.id;
  auth.renderUnlock(root, {
    email: state.client.user.email,
    notice,
    onUnlock: async (password) => {
      const vaultKey = await unlockWithPassword(row, password, userId);
      let data = normalizeData(await decryptData(vaultKey, row.ciphertext, userId));
      let dirty = false;
      // Restore changes that were sealed (encrypted) when the vault locked before they saved.
      if (state.pending && state.pending.userId === userId) {
        try {
          data = normalizeData(await decryptData(vaultKey, state.pending.ciphertext, userId));
          dirty = true;
        } catch { /* stale or unreadable - keep the saved copy */ }
        state.pending = null;
      }
      enterApp(row, vaultKey, data, { dirty });
    },
    onForgot: () => showRecover(row),
    onSignOut: () => signOut(),
  });
}

function showRecover(row) {
  const userId = state.client.user.id;
  auth.renderRecover(root, {
    onRecover: async (recoveryKey, newPassword) => {
      const { kdf, wrappedKey, vaultKey } = await rewrapWithNewPassword(row, userId, { recoveryKey }, newPassword);
      const data = normalizeData(await decryptData(vaultKey, row.ciphertext, userId));
      const updated = await state.client.vaults.update(row.version, { kdf, wrapped_key: wrappedKey });
      toast('Your master password was reset.');
      enterApp(updated, vaultKey, data);
    },
    onErase: async () => {
      await state.client.vaults.remove();
      state.pending = null;
      showCreateVault();
    },
    onBack: () => showUnlock(row),
  });
}

// ---------- The unlocked app ----------

function enterApp(row, vaultKey, data, { dirty = false } = {}) {
  state.vault = createVaultSession({
    client: state.client,
    userId: state.client.user.id,
    vaultKey,
    row,
    data,
    dirty,
    onStatus: setSaveStatus,
  });
  setMoneyFormat(data.settings);
  state.month = monthOf(today());
  state.lastActivity = Date.now();
  clearInterval(state.idleTimer);
  state.idleTimer = setInterval(checkIdle, 15_000);
  buildShell();
  if (!currentRouteId()) history.replaceState(null, '', '#/dashboard');
  render();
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
  const status = h('span', { class: 'save-status', role: 'status', 'aria-live': 'polite' }, h('span', { class: 'dot' }), 'Saved');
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
        h('div', { class: 'spacer' }),
        monthSwitch),
      config.dev ? h('div', { class: 'callout warning dev-callout' },
        icon('info'), h('div', h('strong', 'Local demo mode'), 'Data is stored by the local test server on this computer, and sign-in codes are shown on screen instead of emailed.')) : null,
      page),
    h('nav', { class: 'tabbar', 'aria-label': 'Shortcuts' }, tabLinks, more));
  state.els = { shell, title, monthSwitch, status, page, links: [...links, ...tabLinks], more };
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
    data: state.vault.data,
    today: today(),
    month: state.month,
    user: state.client.user,
    client: state.client,
    vault: state.vault,
    setMonth,
    go: (id) => { location.hash = `#/${id}`; },
    update(mutator, { rerender = true } = {}) {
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
    accountDeleted: () => {
      teardown();
      showSignIn('Your account and all of its data were permanently deleted.');
    },
    vaultErased: () => {
      teardown();
      showCreateVault();
    },
    getTheme,
    setTheme,
  };
}

// ---------- Saving status & conflicts ----------

function setSaveStatus(saveState, error) {
  const el = state.els?.status;
  if (!el) return;
  const labels = {
    saved: 'Saved · encrypted',
    pending: 'Unsaved changes…',
    saving: 'Saving…',
    error: 'Not saved yet - retrying',
    conflict: 'Changed on another device',
  };
  el.className = `save-status ${saveState}`;
  el.replaceChildren(h('span', { class: 'dot' }), labels[saveState] || '');
  if (error && saveState === 'error') el.title = error.message;
  else el.removeAttribute('title');
  if (saveState === 'conflict') showConflict();
}

function showConflict() {
  if (document.querySelector('dialog[data-conflict]')) return;
  const error = h('p', { class: 'form-error', role: 'alert' });
  const choose = (fn, message) => async () => {
    try {
      await fn();
      dlg.close();
      render({ keepScroll: true });
      toast(message);
    } catch (err) {
      error.textContent = err.message;
    }
  };
  const dlg = modal('Your budget changed on another device', h('div', { class: 'stack' },
    h('p', 'Your vault was saved from another device or browser tab after you opened it here. Choose which version to keep.'),
    error,
    h('div', { class: 'modal-actions' },
      h('button', { type: 'button', class: 'btn', onclick: choose(() => state.vault.reloadLatest(), 'Loaded the latest version.') }, 'Use the other version'),
      h('button', { type: 'button', class: 'btn btn-primary', onclick: choose(() => state.vault.overwriteWithMine(), 'Saved this version.') }, 'Keep this version'))));
  dlg.dialog.dataset.conflict = '1';
}

// ---------- Locking, idle timeout, signing out ----------

for (const evt of ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll']) {
  window.addEventListener(evt, () => { state.lastActivity = Date.now(); }, { passive: true, capture: true });
}
document.addEventListener('visibilitychange', () => {
  if (!state.vault) return;
  if (document.visibilityState === 'hidden') state.vault.flush().catch(() => {});
  else checkIdle();
});
window.addEventListener('beforeunload', (e) => {
  if (state.vault?.hasUnsaved) {
    e.preventDefault();
    e.returnValue = '';
  }
});
window.addEventListener('hashchange', () => render());

function checkIdle() {
  if (!state.vault) return;
  const minutes = state.vault.data?.settings.autoLockMinutes || 15;
  if (Date.now() - state.lastActivity > minutes * 60_000) lock('Locked after inactivity.');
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
}

async function lock(notice = 'Your vault is locked.') {
  if (!state.vault) return;
  const vault = state.vault;
  try { await vault.flush(); } catch { /* sealed below */ }
  const sealed = await vault.sealPending().catch(() => null);
  if (sealed) {
    state.pending = { userId: state.client.user.id, ciphertext: sealed };
    notice = `${notice} Some changes weren't saved yet; they'll be saved after you unlock.`;
  }
  const lastRow = vault.row;
  teardown();
  let row = lastRow;
  try { row = (await state.client.vaults.get()) || lastRow; } catch { /* offline - use what we had */ }
  showUnlock(row, notice);
}

async function signOut(scope = 'local') {
  if (state.vault?.hasUnsaved) {
    try { await state.vault.flush(); } catch { /* signing out anyway */ }
  }
  teardown();
  state.pending = null;
  if (state.client) await state.client.signOut(scope);
  showSignIn(scope === 'global' ? 'Signed out on every device.' : 'You are signed out.');
}

start();

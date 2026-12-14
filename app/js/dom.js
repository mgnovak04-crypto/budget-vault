// Tiny DOM helpers. Every piece of text goes into the page through text nodes or
// attributes - never innerHTML - so data (including anything imported from a bank
// CSV) can't inject markup. That also lets the CSP enforce Trusted Types.

import { moneyPlaceholder } from './format.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

function isAttrs(value) {
  return value !== null && typeof value === 'object' && value.constructor === Object;
}

function applyAttrs(el, attrs) {
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') {
      el.setAttribute('class', Array.isArray(value) ? value.filter(Boolean).join(' ') : value);
    } else if (key === 'style' && typeof value === 'object') {
      Object.assign(el.style, value);
    } else if (key === 'dataset') {
      Object.assign(el.dataset, value);
    } else if (key.startsWith('on') && typeof value === 'function') {
      el.addEventListener(key.slice(2), value);
    } else if (key === 'value' || key === 'checked' || key === 'selected') {
      el[key] = value;
    } else {
      el.setAttribute(key, value === true ? '' : String(value));
    }
  }
}

function appendChildren(el, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false || child === true) continue;
    el.append(child instanceof Node ? child : String(child));
  }
}

/** h('div', { class: 'card' }, 'text', otherNode) */
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (isAttrs(attrs)) applyAttrs(el, attrs);
  else if (attrs !== undefined) children.unshift(attrs);
  appendChildren(el, children);
  return el;
}

/** Replaces an element's children, skipping null/undefined/false (replaceChildren would print "null"). */
export function fill(el, ...children) {
  el.replaceChildren(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
}

export function s(tag, attrs, ...children) {
  const el = document.createElementNS(SVG_NS, tag);
  if (isAttrs(attrs)) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value === undefined || value === null || value === false) continue;
      if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value);
      else el.setAttribute(key, String(value));
    }
  } else if (attrs !== undefined) children.unshift(attrs);
  appendChildren(el, children);
  return el;
}

let idCounter = 0;
export function uniqueId(prefix = 'id') {
  idCounter += 1;
  return `${prefix}-${idCounter}`;
}

// ---------- Icons (simple 24px stroke icons) ----------

const ICONS = {
  home: 'M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
  list: 'M9 6h12M9 12h12M9 18h12M4 6h.01M4 12h.01M4 18h.01',
  repeat: 'M17 2l4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4M21 13v2a3 3 0 0 1-3 3H3',
  card: 'M2 7a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2zM2 10h20M6 15h4',
  trend: 'M3 17l6-6 4 4 8-8M15 7h6v6',
  pie: 'M21 12A9 9 0 1 1 12 3v9zM15 3.5A9 9 0 0 1 20.5 9H15z',
  target: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 12h.01',
  bar: 'M4 20V11M10 20V5M16 20v-7M22 20H2',
  calendar: 'M3 6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 10h18M8 2v4M16 2v4',
  sliders: 'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6',
  lock: 'M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4',
  logout: 'M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4M10 17l5-5-5-5M15 12H3',
  plus: 'M12 5v14M5 12h14',
  upload: 'M12 16V4M7 9l5-5 5 5M4 20h16',
  download: 'M12 4v12M7 11l5 5 5-5M4 20h16',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  edit: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4',
  x: 'M6 6l12 12M18 6L6 18',
  left: 'M15 18l-6-6 6-6',
  right: 'M9 6l6 6-6 6',
  'chevron-up': 'M6 15l6-6 6 6',
  'chevron-down': 'M6 9l6 6 6-6',
  menu: 'M4 6h16M4 12h16M4 18h16',
  check: 'M5 12l5 5L20 7',
  alert: 'M12 9v4M12 17h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z',
  info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v5M12 8h.01',
  shield: 'M12 3l8 3v6c0 5-3.5 8.5-8 9-4.5-.5-8-4-8-9V6z',
  eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  eyeOff: 'M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.6 6.6C3.7 8.4 2 12 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  sparkle: 'M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6',
  plane: 'M12 2.5c.8 0 1.5.7 1.5 1.5v5l8 4.5v2l-8-2.5V18l2 1.5V21l-3.5-1-3.5 1v-1.5l2-1.5v-5l-8 2.5v-2l8-4.5V4c0-.8.7-1.5 1.5-1.5z',
  wallet: 'M3 7.5A2.5 2.5 0 0 1 5.5 5H18v3M3 7.5V18a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-9a1 1 0 0 0-1-1H5.5A2.5 2.5 0 0 1 3 7.5zM17 14.5h.01',
  heart: 'M12 20s-7-4.4-9.2-9A5 5 0 0 1 12 6a5 5 0 0 1 9.2 5c-2.2 4.6-9.2 9-9.2 9z',
  receipt: 'M6 2h12v20l-3-2-3 2-3-2-3 2zM9 7h6M9 11h6M9 15h4',
  piggy: 'M5 11a7 6 0 0 1 12-3h2l-1 3a6 6 0 0 1 1 3l2 1v3h-3l-2 3h-3v-2h-3v2H7l-1-3a6 6 0 0 1-1-7zM9 9h3',
  cart: 'M3 4h2l2.5 11h10L20 7H6.5M9 20h.01M17 20h.01',
  arrowIn: 'M12 4v12M7 11l5 5 5-5M5 20h14',
};

export function icon(name, attrs = {}) {
  return s('svg', {
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 2,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
    focusable: 'false',
    ...attrs,
  }, s('path', { d: ICONS[name] || ICONS.info }));
}

// ---------- Dialogs ----------

/** Opens a modal <dialog>. Returns { dialog, close }. */
export function modal(title, content, { wide = false, onClose } = {}) {
  const titleId = uniqueId('dlg');
  const dialog = h('dialog', { class: ['modal', wide && 'wide'], 'aria-labelledby': titleId },
    h('div', { class: 'modal-head' },
      h('h2', { id: titleId }, title),
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', onclick: () => close() }, icon('x'))),
    h('div', { class: 'modal-body' }, content));
  // Clean up right away rather than waiting for the 'close' event, which browsers
  // delay in background tabs (auto-lock often happens while the tab is hidden).
  let finished = false;
  function finish() {
    if (finished) return;
    finished = true;
    dialog.remove();
    onClose?.();
    // Lets the app show changes from another device that waited while this was open.
    document.dispatchEvent(new Event('modal-closed'));
  }
  function close() {
    if (dialog.open) dialog.close();
    finish();
  }
  dialog.addEventListener('close', finish); // Esc key and other native closes
  dialog.closeNow = close;
  document.body.append(dialog);
  dialog.showModal();
  const first = dialog.querySelector('.modal-body input:not([type=hidden]), .modal-body select, .modal-body textarea');
  if (first) first.focus();
  return { dialog, close };
}

/** Promise-based confirmation. Resolves true when confirmed. */
export function confirmDialog({ title, message, confirmLabel = 'Confirm', danger = false, typeToConfirm }) {
  return new Promise((resolve) => {
    let confirmed = false;
    const typed = typeToConfirm
      ? h('input', { class: 'input', autocomplete: 'off', 'aria-label': `Type ${typeToConfirm} to confirm` })
      : null;
    const confirmBtn = h('button', {
      type: 'submit',
      class: ['btn', danger ? 'btn-danger-solid' : 'btn-primary'],
      disabled: Boolean(typeToConfirm),
    }, confirmLabel);
    typed?.addEventListener('input', () => {
      confirmBtn.disabled = typed.value.trim() !== typeToConfirm;
    });
    const form = h('form', {
      class: 'stack',
      onsubmit: (e) => {
        e.preventDefault();
        if (confirmBtn.disabled) return;
        confirmed = true;
        dlg.close();
      },
    },
    ...(Array.isArray(message) ? message : [message]).map((m) => (m instanceof Node ? m : h('p', m))),
    typed ? h('label', { class: 'field' }, h('span', { class: 'field-label' }, `Type ${typeToConfirm} to confirm`), typed) : null,
    h('div', { class: 'modal-actions' },
      h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Cancel'),
      confirmBtn));
    const dlg = modal(title, form, { onClose: () => resolve(confirmed) });
  });
}

// ---------- Toasts ----------

let toastHost;
/**
 * Shows a short message. With `action` ({ label, run }) it gets a button, e.g. Undo,
 * and stays up a little longer so there's time to tap it.
 */
export function toast(message, kind = 'info', ms = 3800, action = null) {
  if (!toastHost || !toastHost.isConnected) {
    toastHost = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
    document.body.append(toastHost);
  }
  const button = action ? h('button', {
    type: 'button',
    class: 'toast-action',
    onclick: () => {
      el.remove();
      action.run();
    },
  }, action.label) : null;
  const el = h('div', { class: ['toast', kind === 'error' && 'error', action && 'has-action'] }, h('span', message), button);
  toastHost.append(el);
  setTimeout(() => el.remove(), action ? Math.max(ms, 7000) : ms);
}

// ---------- Form helpers ----------

export function field(label, control, hint, { full = false } = {}) {
  return h('label', { class: ['field', full && 'full'] },
    h('span', { class: 'field-label' }, label),
    control,
    hint ? h('span', { class: 'field-hint' }, hint) : null);
}

export function input(attrs = {}) {
  return h('input', { class: 'input', ...attrs });
}

export function moneyInput(attrs = {}) {
  return h('input', {
    class: 'input input-money',
    inputmode: 'decimal',
    autocomplete: 'off',
    placeholder: moneyPlaceholder(),
    ...attrs,
  });
}

export function select(options, value, attrs = {}) {
  const el = h('select', { class: 'select', ...attrs },
    options.map((opt) => {
      const [val, label] = Array.isArray(opt) ? opt : [opt.value, opt.label];
      return h('option', { value: val }, label);
    }));
  if (value !== undefined && value !== null) el.value = String(value);
  return el;
}

export function checkbox(label, checked = false, attrs = {}) {
  const box = h('input', { type: 'checkbox', checked, ...attrs });
  return { el: h('label', { class: 'check' }, box, h('span', label)), box };
}

export function segmented(name, options, value, onChange) {
  return h('div', { class: 'segmented', role: 'radiogroup' },
    options.map(([val, label]) => h('label', {},
      h('input', {
        type: 'radio',
        name,
        value: val,
        checked: val === value,
        onchange: (e) => onChange?.(e.target.value),
      }),
      h('span', label))));
}

export function errorText() {
  return h('p', { class: 'form-error', role: 'alert' });
}

/** Wraps an async submit handler with a busy state and error display. */
export function busy(button, errorEl, fn, workingLabel) {
  return async (...args) => {
    if (button.disabled) return;
    const original = [...button.childNodes];
    button.disabled = true;
    if (workingLabel) button.replaceChildren(workingLabel);
    if (errorEl) errorEl.textContent = '';
    try {
      await fn(...args);
    } catch (err) {
      if (errorEl) errorEl.textContent = err?.message || 'Something went wrong.';
      else toast(err?.message || 'Something went wrong.', 'error');
    } finally {
      if (button.isConnected) {
        button.disabled = false;
        button.replaceChildren(...original);
      }
    }
  };
}

export function passwordInput(attrs = {}) {
  const inputEl = h('input', { class: 'input', type: 'password', spellcheck: 'false', autocapitalize: 'off', ...attrs });
  const toggle = h('button', {
    type: 'button',
    class: 'icon-btn',
    'aria-label': 'Show password',
    onclick: () => {
      const show = inputEl.type === 'password';
      inputEl.type = show ? 'text' : 'password';
      toggle.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
      toggle.replaceChildren(icon(show ? 'eyeOff' : 'eye'));
    },
  }, icon('eye'));
  return { el: h('div', { class: 'password-wrap' }, inputEl, toggle), input: inputEl };
}

/** Shows a recovery key so it only wraps between its 4-character groups. */
export function recoveryKeyBox(key) {
  const groups = key.split('-');
  return h('div', { class: 'recovery-key', 'aria-label': 'Recovery key' },
    groups.map((g, i) => h('span', i < groups.length - 1 ? `${g}-` : g)));
}

/** Triggers a file download of in-memory data. */
export function downloadFile(filename, content, type = 'text/plain') {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: filename, hidden: true });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Reads a user-chosen file as text. */
export function pickFile(accept) {
  return new Promise((resolve) => {
    const el = h('input', { type: 'file', accept, hidden: true });
    el.addEventListener('change', () => {
      const file = el.files?.[0];
      el.remove();
      resolve(file || null);
    });
    el.addEventListener('cancel', () => {
      el.remove();
      resolve(null);
    });
    document.body.append(el);
    el.click();
  });
}

// Building blocks shared by the app's pages.

import { h, icon, select } from '../dom.js';
import { FREQUENCIES } from '../finance.js';
import { money, CURRENCIES } from '../format.js';

/** Currency picker that switches the whole app (used in Settings and Get started). */
export function currencySelect(ctx) {
  const el = select(CURRENCIES, ctx.data.settings.currency, { style: { width: 'auto' }, 'aria-label': 'Currency' });
  el.addEventListener('change', () => {
    ctx.update((d) => { d.settings.currency = el.value; }, { rerender: false });
    ctx.settingsChanged();
  });
  return el;
}

export function card(title, sub, ...children) {
  return h('section', { class: 'card' },
    title || sub ? h('div', { class: 'card-head' },
      h('div', {}, title ? h('h2', title) : null, sub ? h('p', { class: 'sub' }, sub) : null)) : null,
    ...children);
}

/** A card whose header has action buttons on the right. */
export function cardWithActions(title, sub, actions, ...children) {
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' },
      h('div', {}, h('h2', title), sub ? h('p', { class: 'sub' }, sub) : null),
      h('div', { class: 'row' }, actions)),
    ...children);
}

export function stat(label, value, sub, valueClass) {
  return h('div', { class: 'stat' },
    h('span', { class: 'stat-label' }, label),
    h('span', { class: ['stat-value', valueClass] }, value),
    sub ? h('span', { class: 'stat-sub' }, sub) : null);
}

export function empty(message, actionLabel, onAction) {
  return h('div', { class: 'empty' },
    h('p', message),
    actionLabel ? h('button', { type: 'button', class: 'btn btn-primary', onclick: onAction }, icon('plus'), actionLabel) : null);
}

export function callout(level, title, detail) {
  const iconName = level === 'good' ? 'check' : level === 'info' ? 'info' : 'alert';
  return h('div', { class: ['callout', level === 'danger' ? 'danger' : level] }, icon(iconName),
    h('div', {}, h('strong', title), detail ? h('span', detail) : null));
}

export function signedMoney(cents) {
  return h('span', { class: ['num', cents < 0 ? 'neg' : ''] }, money(cents));
}

export function addButton(label, onclick, primary = true) {
  return h('button', { type: 'button', class: ['btn', primary ? 'btn-primary' : ''], onclick }, icon('plus'), label);
}

export function iconButton(name, label, onclick) {
  return h('button', { type: 'button', class: 'icon-btn', 'aria-label': label, title: label, onclick }, icon(name));
}

export const FREQUENCY_OPTIONS = Object.entries(FREQUENCIES).map(([value, f]) => [value, f.label]);

export function frequencyLabel(frequency) {
  return FREQUENCIES[frequency]?.label || 'Monthly';
}

export function ordinal(n) {
  const v = n % 100;
  const suffix = v >= 11 && v <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th';
  return `${n}${suffix}`;
}

export const DAY_OPTIONS = Array.from({ length: 31 }, (_, i) => [String(i + 1), ordinal(i + 1)]);
export const MONTH_OPTIONS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
  'September', 'October', 'November', 'December'].map((name, i) => [String(i + 1), name]);

/** Meter with severity: accent < 90%, warning 90-100%, over budget > 100%. */
export function meter(fraction, { done = false } = {}) {
  const cls = done ? 'done' : fraction > 1 ? 'over' : fraction >= 0.9 ? 'warning' : '';
  return h('div', {
    class: ['meter', cls],
    role: 'progressbar',
    'aria-valuemin': 0,
    'aria-valuemax': 100,
    'aria-valuenow': Math.round(Math.min(fraction, 9.99) * 100),
  }, h('span', { style: { width: `${Math.min(100, Math.max(0, fraction * 100))}%` } }));
}

export const DISCLAIMER = 'Budget Vault is an educational planning tool, not financial advice. Check important decisions with a qualified professional.';

/**
 * The bank-statement texts an import learned for a bill, debt or goal (it matches them
 * next time), each with a button to forget it. Edits `list` in place.
 */
export function learnedTexts(list) {
  const host = h('div', { class: 'learned' });
  const render = () => {
    host.replaceChildren(...(list.length ? [
      h('span', { class: 'field-label' }, 'Bank imports also recognize'),
      h('div', { class: 'chips' }, list.map((text, i) => h('span', { class: 'chip chip-static' }, text,
        h('button', {
          type: 'button',
          class: 'chip-x',
          'aria-label': `Forget "${text}"`,
          onclick: () => { list.splice(i, 1); render(); },
        }, icon('x'))))),
    ] : []));
  };
  render();
  return host;
}

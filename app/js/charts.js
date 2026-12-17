// Small hand-written SVG/HTML charts. Colors come from the validated categorical
// palette in styles.css (series-1, series-2, ...) in fixed order; marks are thin,
// gridlines are solid hairlines, and every chart has a hover/focus tooltip plus a
// text or table equivalent elsewhere on the page.

import { h, s } from './dom.js';

// ---------- Shared tooltip ----------

let tip;
let dismissWired = false;
function tooltipEl() {
  if (!tip || !tip.isConnected) {
    tip = h('div', { class: 'chart-tooltip', role: 'tooltip', hidden: true });
    document.body.append(tip);
  }
  if (!dismissWired) {
    // On a touch screen a tapped tooltip stays up (there is no hover to end), so
    // tapping anywhere else or scrolling puts it away.
    dismissWired = true;
    document.addEventListener('pointerdown', (e) => {
      if (!(e.target instanceof Element) || !e.target.closest('.chart .hit, .chart .pie-slice')) hideTip();
    }, true);
    window.addEventListener('scroll', () => hideTip(), { capture: true, passive: true });
  }
  return tip;
}

/** Mouse: show while hovering. Touch: show on tap, and keep it until the next tap. */
function onPoint(target, show, hide) {
  target.addEventListener('pointermove', show);
  target.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'mouse') show(e); });
  target.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') hide(); });
}

// Undoes extra marks drawn with the current tooltip (a line chart's crosshair).
let afterHide = null;
function runAfterHide() {
  const fn = afterHide;
  afterHide = null;
  fn?.();
}

export function showTip(x, y, title, rows) {
  runAfterHide();
  const el = tooltipEl();
  el.replaceChildren(
    h('div', { class: 'tt-title' }, title),
    ...rows.map((r) => h('div', { class: 'tt-row' },
      r.cls ? h('span', { class: ['swatch-line', r.cls] }) : null,
      h('span', { class: 'tt-name' }, r.name),
      h('span', { class: 'tt-val' }, r.value))),
  );
  el.hidden = false;
  const box = el.getBoundingClientRect();
  let left = x + 14;
  if (left + box.width > window.innerWidth - 8) left = x - box.width - 14;
  let top = y - box.height - 12;
  if (top < 8) top = y + 16;
  el.style.left = `${Math.max(8, left)}px`;
  el.style.top = `${Math.max(8, top)}px`;
}

export function hideTip() {
  if (tip) tip.hidden = true;
  runAfterHide();
}

// ---------- Helpers ----------

/** Renders at the container's real pixel width and re-renders when it changes. */
function responsive(height, draw) {
  const box = h('div', { class: 'chart-box' });
  let lastWidth = 0;
  const observer = new ResizeObserver((entries) => {
    if (!box.isConnected) {
      observer.disconnect();
      return;
    }
    const width = Math.floor(entries[0].contentRect.width);
    if (!width || width === lastWidth) return;
    lastWidth = width;
    box.replaceChildren(draw(width, height));
  });
  observer.observe(box);
  return box;
}

function niceMax(value) {
  if (value <= 0) return 1;
  const exp = 10 ** Math.floor(Math.log10(value));
  const f = value / exp;
  const nice = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 4 ? 4 : f <= 5 ? 5 : 10;
  return nice * exp;
}

function columnPath(x, top, width, height, radius) {
  const r = Math.min(radius, width / 2, height);
  return `M${x},${top + height}V${top + r}Q${x},${top} ${x + r},${top}H${x + width - r}`
    + `Q${x + width},${top} ${x + width},${top + r}V${top + height}Z`;
}

function yAxis(svg, { left, right, top, plotHeight, max, compact }) {
  const ticks = 4;
  for (let i = 0; i <= ticks; i++) {
    const value = (max / ticks) * i;
    const y = Math.round(top + plotHeight - (value / max) * plotHeight) + 0.5;
    svg.append(
      s('line', { class: i === 0 ? 'baseline' : 'gridline', x1: left, x2: right, y1: y, y2: y }),
      s('text', { x: left - 8, y: y + 4, 'text-anchor': 'end' }, compact(value)),
    );
  }
}

// ---------- Column chart (one series over time) ----------

/**
 * points: [{ label, title, value, tooltip: [{ name, value, cls }] }]
 * reference: optional { value, label } drawn as a solid hairline (e.g. an average)
 */
export function columnChart({ points, height = 220, compact, format, reference, label }) {
  return responsive(height, (width) => {
    const m = { top: 18, right: 12, bottom: 28, left: 54 };
    const plotWidth = width - m.left - m.right;
    const plotHeight = height - m.top - m.bottom;
    const max = niceMax(Math.max(...points.map((p) => p.value), reference?.value || 0, 1));
    const y = (v) => m.top + plotHeight - (v / max) * plotHeight;
    const band = plotWidth / Math.max(points.length, 1);
    const barWidth = Math.max(4, Math.min(24, band * 0.62));
    const svg = s('svg', { class: 'chart', width, height, viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': label });
    yAxis(svg, { left: m.left, right: width - m.right, top: m.top, plotHeight, max, compact });
    const labelEvery = Math.ceil(points.length / Math.max(2, Math.floor(plotWidth / 46)));

    points.forEach((p, i) => {
      const cx = m.left + band * i + band / 2;
      if (p.value > 0) {
        const top = y(p.value);
        svg.append(s('path', { class: ['f1', p.dim ? 'mark-dim' : ''].join(' '), d: columnPath(cx - barWidth / 2, top, barWidth, y(0) - top, 4) }));
      }
      if (i % labelEvery === 0) svg.append(s('text', { x: cx, y: height - 8, 'text-anchor': 'middle' }, p.label));
      const hit = s('rect', {
        class: 'hit', x: m.left + band * i, y: m.top, width: band, height: plotHeight,
        tabindex: 0, role: 'img', 'aria-label': `${p.title || p.label}: ${format(p.value)}`,
      });
      const show = (e) => {
        const r = hit.getBoundingClientRect();
        showTip(e?.clientX ?? r.left + r.width / 2, e?.clientY ?? r.top + 24, p.title || p.label,
          p.tooltip || [{ name: 'Total', value: format(p.value) }]);
      };
      onPoint(hit, show, hideTip);
      hit.addEventListener('focus', () => show());
      hit.addEventListener('blur', hideTip);
      svg.append(hit);
    });

    if (reference && reference.value > 0) {
      const ry = Math.round(y(reference.value)) + 0.5;
      svg.append(
        s('line', { class: 'ref-line', x1: m.left, x2: width - m.right, y1: ry, y2: ry }),
        s('text', { class: 'ref-label', x: width - m.right, y: ry - 6, 'text-anchor': 'end' }, reference.label),
      );
    }
    return svg;
  });
}

// ---------- Line chart (several series over the same months) ----------

/**
 * series: [{ name, cls: 'l1' | 'l2' | 'l-context', values: [cents by month index] }]
 * Values past the end of a series are treated as 0 (the debt is paid off).
 */
export function lineChart({ series, height = 250, compact, format, xLabel, label }) {
  return responsive(height, (width) => {
    const m = { top: 16, right: 18, bottom: 30, left: 58 };
    const plotWidth = width - m.left - m.right;
    const plotHeight = height - m.top - m.bottom;
    const n = Math.max(1, ...series.map((sr) => sr.values.length - 1));
    const max = niceMax(Math.max(1, ...series.flatMap((sr) => sr.values)));
    const x = (i) => m.left + (Math.min(i, n) / n) * plotWidth;
    const y = (v) => m.top + plotHeight - (v / max) * plotHeight;
    const valueAt = (sr, i) => (i < sr.values.length ? sr.values[i] : 0);
    const svg = s('svg', { class: 'chart', width, height, viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': label });
    yAxis(svg, { left: m.left, right: width - m.right, top: m.top, plotHeight, max, compact });

    const step = [1, 3, 6, 12, 24, 36, 60, 120].find((c) => n / c <= Math.max(2, Math.floor(plotWidth / 70))) || 120;
    for (let i = 0; i <= n; i += step) {
      svg.append(s('text', { x: x(i), y: height - 9, 'text-anchor': i === 0 ? 'start' : 'middle' }, xLabel(i)));
    }

    // Context series first so the highlighted ones draw on top.
    const ordered = [...series].sort((a, b) => Number(b.cls === 'l-context') - Number(a.cls === 'l-context'));
    for (const sr of ordered) {
      const pts = sr.values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`);
      svg.append(s('polyline', { class: `line ${sr.cls}`, points: pts.join(' ') }));
      const last = sr.values.length - 1;
      if (last > 0 && sr.values[last] === 0) {
        svg.append(s('circle', { class: `dot ${sr.cls.replace('l', 'f')}`, cx: x(last), cy: y(0), r: 4 }));
      }
    }

    const cross = s('line', { class: 'crosshair', x1: 0, x2: 0, y1: m.top, y2: m.top + plotHeight, visibility: 'hidden' });
    svg.append(cross);
    let current = n;
    const overlay = s('rect', {
      class: 'hit', x: m.left, y: m.top, width: plotWidth, height: plotHeight,
      tabindex: 0, 'aria-label': `${label}. Use the arrow keys to read values month by month.`,
    });
    const showAt = (i, clientX, clientY) => {
      current = Math.max(0, Math.min(n, i));
      const cx = x(current);
      const r = overlay.getBoundingClientRect();
      const scale = r.width / plotWidth || 1;
      showTip(clientX ?? r.left + (cx - m.left) * scale, clientY ?? r.top + 20, xLabel(current, true),
        series.map((sr) => ({ name: sr.name, value: format(valueAt(sr, current)), cls: sr.cls.replace('l', 's') })));
      cross.setAttribute('x1', cx);
      cross.setAttribute('x2', cx);
      cross.setAttribute('visibility', 'visible');
      afterHide = () => cross.setAttribute('visibility', 'hidden');
    };
    onPoint(overlay, (e) => {
      const r = overlay.getBoundingClientRect();
      const ratio = (e.clientX - r.left) / r.width;
      showAt(Math.round(ratio * n), e.clientX, e.clientY);
    }, hideTip);
    overlay.addEventListener('blur', hideTip);
    overlay.addEventListener('focus', () => showAt(current));
    overlay.addEventListener('keydown', (e) => {
      const delta = { ArrowLeft: -1, ArrowRight: 1, PageDown: -12, PageUp: 12 }[e.key];
      if (delta) {
        e.preventDefault();
        showAt(current + delta);
      } else if (e.key === 'Home' || e.key === 'End') {
        e.preventDefault();
        showAt(e.key === 'Home' ? 0 : n);
      }
    });
    svg.append(overlay);
    return svg;
  });
}

// ---------- Donut (part to whole, by category) ----------

const PIE_COLORS = 7; // series-1..7 in fixed order; anything past them is grouped as muted

/**
 * Groups rows ([{ name, value }], biggest first) into at most eight slices: the seven
 * biggest get the palette colors in order, the rest one muted "Everything else".
 */
export function pieSlices(rows, { restLabel = 'Everything else' } = {}) {
  const positive = rows.filter((r) => r.value > 0);
  const top = positive.length > PIE_COLORS + 1 ? positive.slice(0, PIE_COLORS) : positive.slice(0, PIE_COLORS + 1);
  const slices = top.map((r, i) => ({ ...r, cls: i < PIE_COLORS ? `p${i + 1}` : 'p-muted' }));
  const rest = positive.slice(top.length).reduce((total, r) => total + r.value, 0);
  if (rest > 0) slices.push({ name: restLabel, value: rest, cls: 'p-muted', rest: true });
  return slices;
}

function arcPath(cx, cy, outer, inner, start, end) {
  const point = (radius, angle) => [cx + radius * Math.sin(angle), cy - radius * Math.cos(angle)];
  const large = end - start > Math.PI ? 1 : 0;
  const [ox0, oy0] = point(outer, start);
  const [ox1, oy1] = point(outer, end);
  const [ix1, iy1] = point(inner, end);
  const [ix0, iy0] = point(inner, start);
  const f = (n) => n.toFixed(2);
  return `M${f(ox0)},${f(oy0)}A${outer},${outer} 0 ${large} 1 ${f(ox1)},${f(oy1)}`
    + `L${f(ix1)},${f(iy1)}A${inner},${inner} 0 ${large} 0 ${f(ix0)},${f(iy0)}Z`;
}

/**
 * A donut of slices from pieSlices, the total in the middle and a legend with each
 * slice's amount and share (the text equivalent). Tap or hover a slice for its numbers.
 */
export function donutChart({ slices, format, centerLabel, label, onPick }) {
  const total = slices.reduce((sum, sl) => sum + sl.value, 0);
  const pct = (v) => {
    const share = total ? (v / total) * 100 : 0;
    return share > 0 && share < 1 ? '<1%' : `${Math.round(share)}%`;
  };
  const size = 200;
  const c = size / 2;
  const svg = s('svg', { class: 'chart pie-chart', viewBox: `0 0 ${size} ${size}`, role: 'img', 'aria-label': label });
  let angle = 0;
  for (const sl of slices) {
    const sweep = total ? (sl.value / total) * Math.PI * 2 : 0;
    if (sweep <= 0) continue;
    // A whole ring can't be one arc: draw it as two halves.
    const d = sweep >= Math.PI * 2 - 1e-6
      ? arcPath(c, c, 96, 62, 0, Math.PI) + arcPath(c, c, 96, 62, Math.PI, Math.PI * 2)
      : arcPath(c, c, 96, 62, angle, angle + sweep);
    const path = s('path', {
      class: `pie-slice ${sl.cls}`, d, tabindex: 0, role: 'img', 'aria-label': `${sl.name}: ${format(sl.value)}, ${pct(sl.value)}`,
    });
    const show = (e) => {
      const r = path.getBoundingClientRect();
      showTip(e?.clientX ?? r.left + r.width / 2, e?.clientY ?? r.top + r.height / 2, sl.name,
        [{ name: 'Amount', value: format(sl.value) }, { name: 'Share', value: pct(sl.value) }]);
    };
    onPoint(path, show, hideTip);
    path.addEventListener('focus', () => show());
    path.addEventListener('blur', hideTip);
    svg.append(path);
    angle += sweep;
  }
  svg.append(
    s('text', { class: 'pie-total', x: c, y: c + 2, 'text-anchor': 'middle' }, format(total)),
    s('text', { class: 'pie-caption', x: c, y: c + 22, 'text-anchor': 'middle' }, centerLabel || 'Total'),
  );
  // With onPick, each named slice in the legend is a button (e.g. to list its entries).
  const legendList = h('ul', { class: 'pie-legend' }, slices.map((sl) => h('li', {},
    h('span', { class: ['swatch', sl.cls] }),
    onPick && !sl.rest
      ? h('button', { type: 'button', class: 'name link-btn', title: `Show ${sl.name}`, onclick: () => onPick(sl) }, sl.name)
      : h('span', { class: 'name', title: sl.name }, sl.name),
    h('span', { class: 'value' }, format(sl.value)),
    h('span', { class: 'share' }, pct(sl.value)))));
  return h('div', { class: 'pie' }, svg, legendList);
}

// ---------- HTML bar list (magnitude by category) ----------

/** rows: [{ name, value }] - one series, so one color; values labeled at the bar end. */
export function barList(rows, { format }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return h('div', { class: 'hbars' }, rows.map((r) => h('div', { class: 'hbar' },
    h('span', { class: 'name', title: r.name }, r.name),
    h('div', { class: 'track' },
      h('div', { class: 'fill', style: { width: `${Math.max(0.5, (Math.max(0, r.value) / max) * 100)}%` } })),
    h('span', { class: 'value' }, format(r.value)))));
}

/** Part-to-whole stacked bar with a value legend. segments: [{ label, value, cls }] */
export function flowBar(segments, { format, total }) {
  const positive = segments.filter((seg) => seg.value > 0);
  const base = Math.max(total, positive.reduce((a, seg) => a + seg.value, 0)) || 1;
  return h('div', {},
    h('div', {
      class: 'flowbar',
      role: 'img',
      'aria-label': segments.map((seg) => `${seg.label}: ${format(seg.value)}`).join('; '),
    }, positive.map((seg) => h('span', {
      class: seg.cls,
      title: `${seg.label}: ${format(seg.value)}`,
      style: { width: `${(seg.value / base) * 100}%` },
    }))),
    h('div', { class: 'flow-legend' }, segments.map((seg) => h('div', { class: 'item' },
      h('span', { class: ['swatch', seg.cls] }),
      h('div', {},
        h('div', { class: 'label' }, seg.label),
        h('div', { class: ['value', seg.valueClass] }, format(seg.value)))))));
}

export function legend(items) {
  return h('div', { class: 'legend' }, items.map((item) => h('span', { class: 'legend-item' },
    h('span', { class: [item.line ? 'swatch-line' : 'swatch', item.cls] }),
    item.label)));
}

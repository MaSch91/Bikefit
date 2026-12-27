// SVG-Diagramme mit gemeinsamem Zeitcursor und Zoom. Texte laufen immer über textContent.
import { num as dnum, iso } from './stats.js';

export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(4).filter(k => k != null && k !== false));
  return el;
}
export function s(tag, props = {}, text) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(props)) if (v != null) el.setAttribute(k, v);
  if (text != null) el.textContent = text;
  return el;
}
export const num = (v, digits = 0) => v == null ? '–' :
  (Math.abs(v) < .5 * 10 ** -digits ? 0 : v).toLocaleString('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: digits }).replace('-', '−');
export const day = (d, opt = {}) => new Date(d + 'T12:00').toLocaleDateString('de-DE', { day: 'numeric', month: 'short', ...opt });
const full = { weekday: 'short', year: 'numeric' };

// ---------- Tooltip ----------
const tip = () => document.getElementById('tip');
export function showTip(x, y, title, rows) {
  const t = tip();
  t.replaceChildren(h('strong', {}, title), ...rows.map(r => h('div', {}, r.color && h('i', { style: `background:${r.color}` }), h('b', {}, r.value), h('span', {}, r.name))));
  t.hidden = false;
  const b = t.getBoundingClientRect(), top = y - b.height - 14;
  t.style.left = Math.max(8, Math.min(x - b.width / 2, innerWidth - b.width - 8)) + 'px';
  t.style.top = (top < 8 ? y + 18 : top) + 'px';
}
export const hideTip = () => { tip().hidden = true; };

// ---------- Gemeinsamer Zustand ----------
const watchers = new Set();
export function setCursor(d) { for (const w of [...watchers]) if (w.el.isConnected) { w.seen = true; w.fn(d); } else if (w.seen) watchers.delete(w); }
export function resetCharts() { watchers.clear(); hideTip(); }
function watch(el, fn) { watchers.add({ el, fn, seen: false }); }

export function ticks(lo, hi, whole, n = 4, steps) {
  if (hi <= lo) hi = lo + 1;
  const raw = (hi - lo) / n, p = 10 ** Math.floor(Math.log10(raw));
  const step = steps?.find(v => v >= raw * .999) || [1, 2, 2.5, 5, 10].map(m => m * p).find(v => v >= raw * .999 && (!whole || Number.isInteger(v))) || 1;
  const out = [];
  for (let v = Math.floor(lo / step + 1e-9) * step; ; v += step) { out.push(+v.toFixed(6)); if (v >= hi - 1e-9) return out; }
}
export function responsive(draw, props = {}) {
  const box = h('div', props);
  let last = 0;
  const run = w => box.replaceChildren(draw(w));
  new ResizeObserver(([e]) => { const w = Math.round(e.contentRect.width); if (w && w !== last) run(last = w); }).observe(box);
  box.redraw = () => last && run(last);
  return box;
}
/** Beschriftet eine Zeitachse: Monate bei langen, Tage bei kurzen Zeiträumen. */
export function dateTicks(a, b, width, unit = 1) {
  const span = b - a, out = [];
  if (span > 100) {
    const every = Math.max(1, Math.ceil(span / 30.4 / (width / 56)));
    const d = new Date(a * 864e5); let y = d.getUTCFullYear(), m = d.getUTCMonth() + 1;
    for (; ; m += every) { const t = Date.UTC(y, m, 1) / 864e5; if (t > b) break; out.push([t, new Date(t * 864e5).toLocaleDateString('de-DE', { month: 'short', timeZone: 'UTC' })]); }
  } else {
    const every = [1, 2, 7, 14, 28].find(n => span / n <= width / 62) || 28;
    if (unit > 1) for (let t = a; t <= b; t += Math.max(unit, every)) out.push([t + (unit - 1) / 2, day(iso(t))]);
    else for (let t = Math.ceil(b); t >= a; t -= every) out.unshift([t, day(iso(t))]);
  }
  return out;
}

export function panel(title, sub, body, { wide, table, head, cls } = {}) {
  let open = false;
  const tab = h('div', { class: 'scroll', tabindex: 0, hidden: true });
  const btn = table && h('button', { class: 'quiet', 'aria-pressed': 'false', onclick() {
    open = !open; hideTip(); btn.textContent = open ? 'Diagramm' : 'Tabelle'; btn.setAttribute('aria-pressed', open);
    body.hidden = open; tab.hidden = !open;
    if (open) tab.replaceChildren(makeTable(table()));
  } }, 'Tabelle');
  return h('section', { class: `panel${wide ? ' wide' : ''} ${cls || ''}` }, h('div', { class: 'head' }, h('div', {}, h('h3', {}, title), sub && h('p', { class: 'sub' }, sub)), h('div', { class: 'tools' }, head, btn)), body, tab);
}
export function makeTable({ head, rows }) {
  return h('table', {}, h('thead', {}, h('tr', {}, head.map(c => h('th', { scope: 'col' }, c)))), h('tbody', {}, rows.map(r => h('tr', {}, r.map(c => h('td', {}, c ?? '–'))))));
}
/** Umschalter aus wenigen Optionen. */
export function choice(label, options, value, pick) {
  return h('div', { class: 'choice', role: 'group', 'aria-label': label }, options.map(([k, n]) => h('button', { 'aria-pressed': String(k === value), onclick() {
    for (const b of this.parentNode.children) b.setAttribute('aria-pressed', String(b === this));
    pick(k);
  } }, n)));
}

/* Zeitdiagramm.
   layers: line, area, faint (Einzelwerte hinter einem Schnitt), dots, band und range ({d,lo,hi}), bars (gestapelt)
   unit: Tage je Balken. onZoom(from, to) wird nach dem Aufziehen eines Bereichs gerufen. */
export function timeChart(o) {
  const { from, to, layers, refs = [], unit = 1, fmt = v => num(v), height = 200 } = o;
  const a = dnum(from), b = dnum(to) + (unit > 1 ? unit - 1 : 0);
  const L = layers.map(l => ({ ...l, pts: l.points.filter(p => p.d >= from && p.d <= to && (p.v ?? p.lo) != null).map(p => ({ ...p, t: dnum(p.d) })) }));
  if (!L.some(l => l.pts.some(p => l.type !== 'bars' || p.v > 0))) return panel(o.title, o.sub, h('p', { class: 'empty' }, o.none || 'Keine Daten in diesem Zeitraum.'), { ...o, table: null });
  const bars = L.filter(l => l.type === 'bars'), totals = new Map();
  for (const l of bars) for (const p of l.pts) totals.set(p.t, (totals.get(p.t) || 0) + p.v);
  const vals = [...L.filter(l => l.type !== 'bars').flatMap(l => l.pts.flatMap(p => p.v == null ? [p.lo, p.hi] : [p.v])), ...totals.values(), ...refs.map(r => r.value), ...(bars.length || o.zero ? [0] : [])];
  const tk = ticks(Math.min(...vals), Math.max(...vals), fmt(.4) === fmt(0), height < 150 ? 2 : 4, fmt.steps), lo = tk[0], hi = tk.at(-1);

  // Legende und Ablesung in einem: zeigt den letzten Stand oder den Tag unter dem Zeiger.
  const when = h('span', { class: 'when' }), cells = L.map(l => ({ l, b: h('b') }));
  const readout = h('div', { class: 'readout' }, cells.map(c => h('span', {}, h('i', { class: c.l.type === 'bars' || c.l.type === 'band' || c.l.type === 'range' ? 'box' : c.l.type === 'dots' || c.l.type === 'faint' ? 'pt' : c.l.dash ? 'dash' : '', style: `${c.l.dash ? 'border-color' : 'background'}:${c.l.color}${c.l.type === 'band' || c.l.type === 'faint' ? ';opacity:.5' : ''}` }), c.l.name, c.b)), when);
  const show = p => !p ? '–' : p.v == null ? `${fmt(p.lo)} bis ${fmt(p.hi)}` : fmt(p.v);
  const at = (l, t) => l.pts.find(p => t >= p.t && t < p.t + unit);
  const latest = o.at ? dnum(o.at) : Math.max(...L.flatMap(l => l.pts.map(p => p.t)));
  const read = t => {
    const T = t ?? latest;
    for (const c of cells) c.b.textContent = show(at(c.l, T) || (t == null && !o.at ? c.l.pts.at(-1) : null) || (c.l.type === 'bars' ? { v: 0 } : null));
    when.textContent = unit > 1 ? `Woche ab ${day(iso(T - (T - 4) % 7))}` + (bars.length > 1 ? `, gesamt ${fmt(totals.get(T - (T - 4) % 7) || 0)}` : '') : (t == null ? (o.at ? 'Stand ' : 'zuletzt ') : '') + day(iso(T), t == null ? {} : full);
  };
  read(null);

  let cursor = () => {};
  const plot = responsive(W => {
    const H = height, X0 = Math.max(...tk.map(t => fmt(t).length)) * 6.6 + 10, R = 6, T = 14, B = 22, w = W - X0 - R, ht = H - T - B;
    const half = unit > 1 || bars.length || L.some(l => l.type === 'range') ? .5 : 0;
    const x = t => X0 + w * (t - a + half) / Math.max(1, b - a + 2 * half), y = v => { const f = (v - lo) / (hi - lo); return T + ht * (o.flip ? f : 1 - f); };
    const g = s('svg', { viewBox: `0 0 ${W} ${H}`, height: H, tabindex: 0, role: 'img', 'aria-label': `${o.title}. Mit den Pfeiltasten durch die Werte gehen.` });
    for (const t of tk) g.append(s('line', { x1: X0, x2: W - R, y1: y(t), y2: y(t), class: t === 0 && lo < 0 ? 'base' : 'grid' }), s('text', { x: X0 - 8, y: y(t) + 4, 'text-anchor': 'end' }, fmt(t)));
    for (const [t, text] of dateTicks(a, b, w, unit)) { const X = x(t); if (X > X0 + 10 && X < W - 16) g.append(s('text', { x: X, y: H - 4, 'text-anchor': 'middle' }, text)); }
    const step = w / (b - a + 1);
    const runs = l => { const out = []; let cur; for (const p of l.pts) { if (!cur || p.t - cur.at(-1).t > (l.join || 1)) out.push(cur = []); cur.push(p); } return out; };
    const P = p => `${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`;
    const draw = {
      band: l => runs(l).forEach(r => r.length > 1 && g.append(s('path', { d: 'M' + r.map(p => `${x(p.t)},${y(p.hi)}`).join('L') + 'L' + r.slice().reverse().map(p => `${x(p.t)},${y(p.lo)}`).join('L') + 'Z', fill: l.color, opacity: .16 }))),
      range: l => { const bw = Math.min(14, Math.max(1.5, step - 2)); l.pts.forEach(p => g.append(s('rect', { x: x(p.t) - bw / 2, width: bw, y: Math.min(y(p.lo), y(p.hi)), height: Math.abs(y(p.hi) - y(p.lo)), rx: Math.min(4, bw / 2), fill: l.color }))); },
      line: l => runs(l).forEach(r => {
        if (l.fill) g.append(s('path', { d: `M${x(r[0].t)},${y(Math.max(0, lo))}L` + r.map(P).join('L') + `L${x(r.at(-1).t)},${y(Math.max(0, lo))}Z`, fill: l.color, opacity: .13 }));
        g.append(r.length > 1 ? s('path', { d: 'M' + r.map(P).join('L'), class: 'line' + (l.dash ? ' ahead' : ''), stroke: l.color }) : s('circle', { cx: x(r[0].t), cy: y(r[0].v), r: 2.5, fill: l.color }));
      }),
      faint: l => l.pts.forEach(p => g.append(s('circle', { cx: x(p.t), cy: y(p.v), r: 2, fill: l.color, opacity: .4 }))),
      dots: l => l.pts.forEach(p => g.append(s('circle', { cx: x(p.t), cy: y(p.v), r: 4.5, fill: l.color, class: 'ring' }))),
    };
    for (const l of L) draw[l.type]?.(l);
    if (bars.length) {
      const bw = Math.min(26, Math.max(1.5, step * unit - 3)), base = new Map(), off = unit > 1 ? (unit - 1) / 2 : 0;
      const top = new Map(); bars.forEach(l => l.pts.forEach(p => p.v > 0 && top.set(p.t, l)));
      for (const l of bars) for (const p of l.pts) {
        if (!(p.v > 0)) continue;
        const from0 = base.get(p.t) || 0, gap = from0 ? 2 : 0, y1 = y(from0) - gap, y0 = Math.min(y1 - .5, y(from0 + p.v)); base.set(p.t, from0 + p.v);
        const X = x(p.t + off) - bw / 2, c = top.get(p.t) === l ? Math.min(4, bw / 2, y1 - y0) : 0;
        g.append(s('path', { fill: l.color, 'data-t': p.t, class: 'bar', d: `M${X},${y1}V${y0 + c}q0,${-c} ${c},${-c}h${bw - 2 * c}q${c},0 ${c},${c}V${y1}Z` }));
      }
    }
    for (const r of refs) g.append(s('line', { x1: X0, x2: W - R, y1: y(r.value), y2: y(r.value), class: 'refline' }), s('text', { x: X0 + 6, y: y(r.value) + (y(r.value) < T + 16 ? 15 : -5), class: 'ref' }, `${r.name} ${fmt(r.value)}`));

    const line = s('line', { y1: T, y2: T + ht, class: 'cursor' }), marks = s('g'), brush = s('rect', { y: T, height: ht, class: 'brush', width: 0 });
    g.append(brush, line, marks);
    cursor = t => {
      const on = t != null && t >= a && t <= b;
      line.style.display = on && unit === 1 ? '' : 'none'; marks.replaceChildren();
      if (on && unit === 1) { line.setAttribute('x1', x(t)); line.setAttribute('x2', x(t)); }
      if (on) for (const l of L) { const p = at(l, t); if (p && p.v != null && l.type !== 'bars') marks.append(s('circle', { cx: x(p.t), cy: y(p.v), r: 5, fill: l.color, class: 'ring' })); }
      g.querySelectorAll('.bar').forEach(e => { e.style.opacity = !on || (t >= +e.dataset.t && t < +e.dataset.t + unit) ? 1 : .4; });
    };
    cursor(null);
    const dayAt = e => { const px = e.clientX - g.getBoundingClientRect().left; return Math.max(a, Math.min(b, Math.round(a - half + (px - X0) / w * (b - a + 2 * half)))); };
    // Punktwolken haben nicht an jedem Tag einen Wert, dort rastet der Zeiger ein.
    const stops = L.every(l => l.type === 'dots') ? L.flatMap(l => l.pts.map(p => p.t)) : null;
    const snap = t => stops ? stops.reduce((m, v) => Math.abs(v - t) < Math.abs(m - t) ? v : m, stops[0]) : t;
    let start = null, cur = null;
    const go = t => { cur = snap(t); setCursor(iso(cur)); };
    g.addEventListener('pointerdown', e => { if (e.pointerType === 'mouse' && e.button === 0 && o.onZoom) { start = dayAt(e); g.setPointerCapture(e.pointerId); } });
    g.addEventListener('pointermove', e => {
      const t = dayAt(e); go(t);
      if (start != null) { const p = x(Math.min(start, t)), q = x(Math.max(start, t)); brush.setAttribute('x', p); brush.setAttribute('width', q - p); }
    });
    g.addEventListener('pointerup', e => { if (start == null) return; const t = dayAt(e), p = Math.min(start, t), q = Math.max(start, t); start = null; brush.setAttribute('width', 0); if (q - p >= 6) o.onZoom(iso(p), iso(q)); });
    g.addEventListener('pointerleave', () => { if (start == null) setCursor(null); });
    g.addEventListener('blur', () => setCursor(null));
    g.addEventListener('keydown', e => {
      const dir = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (!dir) return; e.preventDefault();
      if (stops) { const i = cur == null ? stops.length : stops.indexOf(cur); go(stops[Math.max(0, Math.min(stops.length - 1, i + dir))]); }
      else go(Math.max(a, Math.min(b, (cur ?? b + 1) + dir * unit)));
    });
    return g;
  }, { class: 'plot' });
  watch(plot, d => { const t = d == null ? null : dnum(d); read(t != null && t >= a && t <= b ? t : null); cursor(t); });

  const table = () => {
    const all = [...new Set(L.flatMap(l => l.pts.map(p => p.t)))].sort((p, q) => q - p);
    return { head: [unit > 1 ? 'Woche ab' : 'Datum', ...L.map(l => l.name), ...refs.map(r => r.name)], rows: all.map(t => [day(iso(t), { year: 'numeric' }), ...L.map(l => show(l.pts.find(p => p.t === t))), ...refs.map(r => fmt(r.value))]) };
  };
  return panel(o.title, o.sub, h('div', {}, readout, plot), { ...o, table });
}

/** Das Etappenprofil: Fitness als Berg, darüber hinausragende Ermüdung dahinter. */
export function profile({ days, acts, colors, selected, pick }) {
  const a = dnum(days[0].date), b = dnum(days.at(-1).date), by = new Map(days.map(r => [r.date, r]));
  const readout = h('p', { class: 'ridge-read' });
  const tell = d => { const r = by.get(d); if (r) readout.replaceChildren(h('b', {}, day(d, { weekday: 'short' })), ` Fitness ${num(r.ctl)}, Ermüdung ${num(r.atl)}, Form ${num(r.form)}`); };
  tell(selected);
  const plot = responsive(W => {
    const H = W < 600 ? 190 : 250, base = H - 46, T = 26, top = Math.max(20, ...days.map(r => Math.max(r.ctl, r.atl)));
    const x = t => W * (t - a) / Math.max(1, b - a), y = v => base - (base - T) * v / top;
    const path = k => `M0,${H}L` + days.map((r, i) => `${x(a + i).toFixed(1)},${y(r[k]).toFixed(1)}`).join('L') + `L${W},${H}Z`;
    const g = s('svg', { viewBox: `0 0 ${W} ${H}`, height: H, tabindex: 0, role: 'slider', 'aria-label': 'Tag im Fitnessverlauf wählen', 'aria-valuemin': 0, 'aria-valuemax': b - a, 'aria-valuenow': dnum(selected) - a, 'aria-valuetext': day(selected, full) });
    g.append(s('path', { d: path('atl'), class: 'ridge-back' }), s('path', { d: path('ctl'), class: 'ridge-front' }), s('path', { d: 'M' + days.map((r, i) => `${x(a + i).toFixed(1)},${y(r.ctl).toFixed(1)}`).join('L'), class: 'ridge-line' }));
    for (const e of acts) { const t = dnum(e.date); if (t < a || t > b) continue; g.append(s('circle', { cx: Math.max(5, Math.min(W - 5, x(t))), cy: base + 8, r: Math.max(1.6, Math.min(6, Math.sqrt(e.load) / 2.3)), fill: colors[e.sport] })); }
    for (const [t, text] of dateTicks(a, b, W)) if (x(t) > 24 && x(t) < W - 24) g.append(s('text', { x: x(t), y: H - 8, 'text-anchor': 'middle' }, text));
    const flag = (cls, d) => { const m = s('g', { class: cls }); if (!by.has(d)) return m; const X = Math.max(6, Math.min(W - 6, x(dnum(d)))), Y = y(by.get(d).ctl); m.append(s('line', { x1: X, x2: X, y1: 4, y2: base }), s('circle', { cx: X, cy: Y, r: 5.5 })); return m; };
    const sel = flag('flag', selected); let hov = s('g'); g.append(sel, hov);
    const at = e => iso(Math.round(a + Math.max(0, Math.min(1, (e.clientX - g.getBoundingClientRect().left) / W)) * (b - a)));
    g.addEventListener('pointermove', e => { const d = at(e), n = flag('hover', d); hov.replaceWith(n); hov = n; tell(d); });
    g.addEventListener('pointerleave', () => { hov.replaceChildren(); tell(selected); });
    g.addEventListener('click', e => pick(at(e)));
    g.addEventListener('keydown', e => { const n = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (n) { e.preventDefault(); const t = dnum(selected) + n; if (t >= a && t <= b) pick(iso(t), true); } });
    return g;
  }, { class: 'ridge' });
  return [readout, plot];
}

/** Wo liegt der Wert zwischen den eigenen letzten 60 Tagen? Rechts ist immer besser. */
export function scale({ name, value, fmt, hist, low, high, lowBetter, note }) {
  const all = hist.concat(value ?? []);
  if (value == null || hist.length < 14) return h('div', { class: 'scale' }, h('div', { class: 'scale-top' }, h('span', {}, name), h('b', {}, value == null ? '–' : fmt(value))), h('p', {}, value == null ? 'Kein Messwert an diesem Tag' : 'Vergleich ab 14 Messwerten'));
  let lo = Math.min(...all), hi = Math.max(...all); if (hi === lo) hi = lo + 1;
  const x = v => { const f = (v - lo) / (hi - lo); return 2 + 96 * (lowBetter ? 1 - f : f); };
  const g = s('svg', { viewBox: '0 0 100 24', preserveAspectRatio: 'none', height: 24, 'aria-hidden': 'true' });
  const p = x(low), q = x(high);
  g.append(s('rect', { x: Math.max(0, Math.min(p, q)), width: Math.min(100, Math.abs(q - p)), y: 4, height: 16, class: 'normal' }));
  for (const v of hist) g.append(s('line', { x1: x(v), x2: x(v), y1: 7, y2: 17, class: 'tick' }));
  const state = value < low ? 'unter' : value > high ? 'über' : 'im';
  return h('div', { class: 'scale' }, h('div', { class: 'scale-top' }, h('span', {}, name), h('b', {}, fmt(value))), h('div', { class: 'scale-track' }, g, h('i', { style: `left:${x(value)}%` })), h('p', {}, note || `${state === 'im' ? 'Im Normalbereich' : `${state === 'über' ? 'Über' : 'Unter'} deinem Normalbereich`} von ${fmt(low)} bis ${fmt(high)}`));
}

export function spark(values, color = 'var(--fit)') {
  const l = values.map((v, i) => [i, v]).filter(p => p[1] != null); if (l.length < 2) return null;
  const v = l.map(p => p[1]), lo = Math.min(...v), hi = Math.max(...v), P = ([i, n]) => `${(i / (values.length - 1) * 100).toFixed(1)},${(hi === lo ? 14 : 25 - (n - lo) / (hi - lo) * 22).toFixed(1)}`;
  const g = s('svg', { viewBox: '0 0 100 28', preserveAspectRatio: 'none', height: 28, 'aria-hidden': 'true', class: 'spark' });
  g.append(s('path', { d: 'M' + l.map(P).join('L'), stroke: color })); return g;
}

/** Ein Jahr Training als Kalender. */
export function calendar({ days, level, describe, pick }) {
  const a = dnum(days[0].date), first = a - (a + 3) % 7, cols = Math.floor((dnum(days.at(-1).date) - first) / 7) + 1;
  const box = h('div', { class: 'scroll-x' }); const C = 17, W = cols * C + 26;
  const g = s('svg', { viewBox: `0 0 ${W} ${7 * C + 20}`, style: `min-width:${Math.min(W, 860)}px`, role: 'group', 'aria-label': 'Kalender der Trainingslast' });
  ['Mo', 'Mi', 'Fr'].forEach((n, i) => g.append(s('text', { x: 0, y: 20 + i * 2 * C + 12 }, n)));
  let month = '';
  for (const r of days) {
    const t = dnum(r.date), c = Math.floor((t - first) / 7), wd = (t + 3) % 7, X = 26 + c * C, Y = 20 + wd * C;
    if (r.date.slice(0, 7) !== month) { if (month && c < cols - 1) g.append(s('text', { x: X, y: 11 }, day(r.date, { day: undefined }))); month = r.date.slice(0, 7); }
    const e = s('rect', { x: X, y: Y, width: C - 3, height: C - 3, rx: 3, class: 'cell l' + level(r), 'data-d': r.date }); g.append(e);
  }
  g.addEventListener('pointermove', e => { const d = e.target.dataset?.d; if (!d) return hideTip(); const b = e.target.getBoundingClientRect(); showTip(b.left + b.width / 2, b.top, day(d, full), describe(d)); });
  g.addEventListener('pointerleave', hideTip);
  g.addEventListener('click', e => { if (e.target.dataset?.d) pick(e.target.dataset.d); });
  box.append(g); requestAnimationFrame(() => { box.scrollLeft = box.scrollWidth; });
  return box;
}

/** Leistungskurve auf logarithmischer Zeitachse. */
export function curve({ series, fmt }) {
  const names = { 5: '5 s', 30: '30 s', 60: '1 min', 300: '5 min', 1200: '20 min', 3600: '60 min' }, keys = Object.keys(names).map(Number);
  const vals = series.flatMap(r => keys.map(k => r.data[k]?.v)).filter(v => v != null), tk = ticks(0, Math.max(...vals), fmt(.4) === fmt(0));
  return responsive(W => {
    const H = 260, X0 = 46, R = 26, T = 12, B = 24, w = W - X0 - R, lx = k => X0 + w * Math.log(k / 5) / Math.log(720), y = v => T + (H - T - B) * (1 - v / tk.at(-1));
    const g = s('svg', { viewBox: `0 0 ${W} ${H}`, height: H, tabindex: 0, role: 'img', 'aria-label': 'Leistungskurve. Mit den Pfeiltasten durch die Dauern gehen.' });
    for (const t of tk) g.append(s('line', { x1: X0, x2: W - R, y1: y(t), y2: y(t), class: 'grid' }), s('text', { x: X0 - 8, y: y(t) + 4, 'text-anchor': 'end' }, fmt(t)));
    for (const k of keys) if (W > 460 || k !== 60) g.append(s('text', { x: lx(k), y: H - 4, 'text-anchor': 'middle' }, names[k]));
    for (const r of series.slice().reverse()) { const p = keys.filter(k => r.data[k]); g.append(s('path', { d: 'M' + p.map(k => `${lx(k)},${y(r.data[k].v)}`).join('L'), class: 'line', stroke: r.color })); if (r.main) p.forEach(k => g.append(s('circle', { cx: lx(k), cy: y(r.data[k].v), r: 4.5, fill: r.color, class: 'ring' }))); }
    const line = s('line', { y1: T, y2: H - B, class: 'cursor', style: 'display:none' }); g.append(line); let cur = keys.length;
    const go = i => { cur = i; const k = keys[i], b = g.getBoundingClientRect(); line.style.display = ''; line.setAttribute('x1', lx(k)); line.setAttribute('x2', lx(k)); showTip(b.left + lx(k), b.top + 20, names[k], series.filter(r => r.data[k]).map(r => ({ color: r.color, value: fmt(r.data[k].v), name: `${r.name}, ${day(r.data[k].date)}` }))); };
    const off = () => { line.style.display = 'none'; hideTip(); };
    g.addEventListener('pointermove', e => { const px = e.clientX - g.getBoundingClientRect().left; go(keys.reduce((m, k, i) => Math.abs(lx(k) - px) < Math.abs(lx(keys[m]) - px) ? i : m, 0)); });
    g.addEventListener('pointerleave', off); g.addEventListener('blur', off);
    g.addEventListener('keydown', e => { const n = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (n) { e.preventDefault(); go(Math.max(0, Math.min(keys.length - 1, cur + n))); } });
    return g;
  }, { class: 'plot' });
}

/** Streudiagramm zu einem Zusammenhang, mit den Mittelwerten beider Gruppen. */
export function scatter({ points, split, low, high, fx, fy, xName, yName }) {
  const xs = points.map(p => p.x), ys = points.map(p => p.y), tx = ticks(Math.min(...xs), Math.max(...xs), fx(.4) === fx(0)), ty = ticks(Math.min(...ys), Math.max(...ys), true, 3);
  return responsive(W => {
    const H = 210, X0 = 34, R = 12, T = 8, B = 38, x = v => X0 + (W - X0 - R) * (v - tx[0]) / (tx.at(-1) - tx[0]), y = v => T + (H - T - B) * (1 - (v - ty[0]) / (ty.at(-1) - ty[0]));
    const g = s('svg', { viewBox: `0 0 ${W} ${H}`, height: H, role: 'img', 'aria-label': `${yName} gegen ${xName}` });
    for (const t of ty) g.append(s('line', { x1: X0, x2: W - R, y1: y(t), y2: y(t), class: 'grid' }), s('text', { x: X0 - 6, y: y(t) + 4, 'text-anchor': 'end' }, fy(t)));
    for (const t of tx) g.append(s('text', { x: x(t), y: H - 20, 'text-anchor': 'middle' }, fx(t)));
    g.append(s('text', { x: W - R, y: H - 3, 'text-anchor': 'end' }, xName));
    for (const p of points) g.append(s('circle', { cx: x(p.x), cy: y(p.y), r: 3.5, class: 'spot' }));
    for (const [v, p, q] of [[low, tx[0], split], [high, split, tx.at(-1)]]) g.append(s('line', { x1: x(p) + 3, x2: x(q) - 3, y1: y(v), y2: y(v), class: 'group' }));
    const ring = s('circle', { r: 6, class: 'pick', style: 'display:none' }); g.append(ring);
    g.addEventListener('pointermove', e => { const b = g.getBoundingClientRect(), px = e.clientX - b.left, py = e.clientY - b.top; const p = points.reduce((m, q) => (x(q.x) - px) ** 2 + (y(q.y) - py) ** 2 < (x(m.x) - px) ** 2 + (y(m.y) - py) ** 2 ? q : m); ring.style.display = ''; ring.setAttribute('cx', x(p.x)); ring.setAttribute('cy', y(p.y)); showTip(b.left + x(p.x), b.top + y(p.y), day(p.d, full), [{ value: fy(p.y), name: yName }, { value: fx(p.x), name: xName }]); });
    g.addEventListener('pointerleave', () => { ring.style.display = 'none'; hideTip(); });
    return g;
  }, { class: 'plot' });
}

/** Formplaner: vergangene Lasten fest, kommende Balken ziehbar. */
export function planner({ days, plan, simulate, change }) {
  const past = days.slice(-21), a = dnum(past[0].date), n = plan.length, limit = Math.max(120, Math.ceil(Math.max(...days.slice(-90).map(r => r.load)) * 1.25 / 20) * 20);
  const tk = ticks(0, limit, true), top = tk.at(-1);
  return responsive(W => {
    const H = 280, X0 = 34, R = 6, T = 14, B = 24, total = past.length + n, step = (W - X0 - R) / total, bw = Math.min(26, step - 3);
    const x = i => X0 + step * (i + .5), y = v => T + (H - T - B) * (1 - v / top);
    const g = s('svg', { viewBox: `0 0 ${W} ${H}`, height: H, class: 'planner', role: 'group', 'aria-label': 'Geplante Last je Tag' });
    g.append(s('rect', { x: X0 + step * past.length, y: T, width: step * n, height: H - T - B, class: 'future' }));
    for (const t of tk) g.append(s('line', { x1: X0, x2: W - R, y1: y(t), y2: y(t), class: 'grid' }), s('text', { x: X0 - 6, y: y(t) + 4, 'text-anchor': 'end' }, num(t)));
    past.forEach((r, i) => r.load && g.append(s('rect', { x: x(i) - bw / 2, y: y(r.load), width: bw, height: y(0) - y(r.load), rx: Math.min(3, bw / 2), class: 'done' })));
    g.append(s('text', { x: X0 + step * past.length + 6, y: T + 13 }, W < 520 ? 'Plan' : 'Plan: Balken ziehen'));
    const lines = s('g'), paint = () => {
      const all = [...past, ...simulate(plan)];
      lines.replaceChildren(...['ctl', 'atl'].flatMap(k => [[0, past.length, ''], [past.length - 1, total, 'ahead']].map(([p, q, c]) => s('path', { d: 'M' + all.slice(p, q).map((r, i) => `${x(p + i)},${y(Math.min(top, r[k]))}`).join('L'), class: 'line ' + c, stroke: k === 'ctl' ? 'var(--fit)' : 'var(--fat)' }))));
    };
    const every = Math.ceil(58 / step);
    for (let i = total - 1; i >= 0; i -= every) if (x(i) > X0 + 16) g.append(s('text', { x: Math.min(x(i), W - 20), y: H - 5, 'text-anchor': 'middle' }, day(iso(a + i))));
    plan.forEach((v, i) => {
      const X = x(past.length + i), d = iso(a + past.length + i), bar = s('rect', { x: X - bw / 2, width: bw, rx: Math.min(3, bw / 2), class: 'todo' }), grip = s('rect', { x: X - Math.min(bw, 14) / 2, width: Math.min(bw, 14), height: 4, rx: 2, class: 'grip' });
      const hit = s('rect', { x: X - step / 2, y: T, width: step, height: H - T - B, class: 'hit', tabindex: 0, role: 'slider', 'aria-label': `Last am ${day(d, { weekday: 'long' })}`, 'aria-valuemin': 0, 'aria-valuemax': top });
      const set = (val, say) => {
        plan[i] = Math.max(0, Math.min(top, Math.round(val / 5) * 5)); const Y = y(plan[i]);
        bar.setAttribute('y', Y); bar.setAttribute('height', Math.max(0, y(0) - Y)); grip.setAttribute('y', Y - 2); hit.setAttribute('aria-valuenow', plan[i]);
        if (say) { paint(); change(plan); const b = g.getBoundingClientRect(); showTip(b.left + X, b.top + Y, day(d, { weekday: 'long' }), [{ value: num(plan[i]), name: 'Last' }, { value: num(simulate(plan)[i].form), name: 'Form am Morgen' }]); }
      };
      set(v);
      const move = e => set((1 - (e.clientY - g.getBoundingClientRect().top - T) / (H - T - B)) * top, true);
      hit.addEventListener('pointerdown', e => { hit.setPointerCapture(e.pointerId); move(e); });
      hit.addEventListener('pointermove', e => { if (hit.hasPointerCapture(e.pointerId)) move(e); });
      hit.addEventListener('pointerup', hideTip); hit.addEventListener('blur', hideTip); hit.addEventListener('pointerleave', e => { if (!hit.hasPointerCapture(e.pointerId)) hideTip(); });
      hit.addEventListener('keydown', e => { const k = { ArrowUp: 5, ArrowDown: -5 }[e.key]; if (k) { e.preventDefault(); set(plan[i] + k, true); } });
      g.append(bar, grip, hit);
    });
    lines.style.pointerEvents = 'none'; g.append(lines); paint();
    return g;
  }, { class: 'plot' });
}

/** Verläufe einer Einheit untereinander auf gemeinsamer Zeitachse. Ziehen markiert einen Abschnitt.
    lanes: {name, values, fmt, color, flip, fill, lines: [{v, name}]}, pick(i, j) oder pick(null). */
export function streams({ t, lanes, label, pick, remote = {} }) {
  const n = t.length, q = (list, p) => list[Math.max(0, Math.min(list.length - 1, Math.floor(p * list.length)))];
  const L = lanes.map(l => { const v = l.values.filter(x => x != null).sort((a, b) => a - b); let lo = q(v, .01), hi = q(v, .995); if (hi - lo < (l.min || 0)) { const m = (hi + lo) / 2; lo = m - l.min / 2; hi = m + l.min / 2; } if (hi === lo) hi = lo + 1; return { ...l, lo, hi }; });
  let sel = null;
  return responsive(W => {
    const LH = W < 600 ? 72 : 88, GAP = 30, X0 = 2, w = W - 4, H = L.length * (LH + GAP) + 22, x = i => X0 + w * t[i] / t[n - 1];
    const g = s('svg', { viewBox: `0 0 ${W} ${H}`, height: H, tabindex: 0, role: 'img', 'aria-label': 'Verlauf der Einheit. Pfeiltasten bewegen den Zeiger, mit Umschalttaste markieren sie einen Abschnitt.' }), values = [];
    const brush = s('rect', { y: 0, height: H - 22, class: 'brush', width: 0 }); g.append(brush);
    L.forEach((l, k) => {
      const top = k * (LH + GAP) + GAP, y = v => { const f = (Math.max(l.lo, Math.min(l.hi, v)) - l.lo) / (l.hi - l.lo); return top + LH * (l.flip ? f : 1 - f); };
      g.append(s('line', { x1: X0, x2: W - 2, y1: top + LH, y2: top + LH, class: 'grid' }));
      for (const r of l.lines || []) if (r.v > l.lo && r.v < l.hi) g.append(s('line', { x1: X0, x2: W - 2, y1: y(r.v), y2: y(r.v), class: 'zoneline' }), s('text', { x: W - 4, y: y(r.v) - 3, 'text-anchor': 'end', class: 'ref' }, r.name));
      const runs = []; let cur = null; l.values.forEach((v, i) => { if (v == null) { cur = null; return; } if (!cur) runs.push(cur = []); cur.push(`${x(i).toFixed(1)},${y(v).toFixed(1)}`); });
      for (const r of runs) { if (l.fill) g.append(s('path', { d: `M${r[0].split(',')[0]},${top + LH}L${r.join('L')}L${r.at(-1).split(',')[0]},${top + LH}Z`, fill: l.color, opacity: .22 })); g.append(s('path', { d: 'M' + r.join('L'), class: 'line thin', stroke: l.color })); }
      const name = s('text', { x: X0, y: top - 10, class: 'lane' }, l.name), val = s('tspan', { dx: 8, class: 'laneval' }); name.append(val); g.append(name);
      const mark = s('circle', { r: 4.5, fill: l.color, class: 'ring', style: 'display:none' }); values.push({ l, val, mark, y });
    });
    const steps = [300, 600, 900, 1200, 1800, 3600, 7200].find(v => t[n - 1] / v <= w / 70) || 7200;
    for (let v = steps; v < t[n - 1] * .97; v += steps) g.append(s('text', { x: X0 + w * v / t[n - 1], y: H - 4, 'text-anchor': 'middle' }, label(v)));
    const line = s('line', { y1: 8, y2: H - 22, class: 'cursor', style: 'display:none' }); g.append(line, ...values.map(v => v.mark));
    let cur = 0, start = null;
    const go = i => { cur = i; line.style.display = ''; line.setAttribute('x1', x(i)); line.setAttribute('x2', x(i)); for (const v of values) { const z = v.l.values[i]; v.val.textContent = z == null ? '–' : v.l.fmt(z); v.mark.style.display = z == null ? 'none' : ''; if (z != null) { v.mark.setAttribute('cx', x(i)); v.mark.setAttribute('cy', v.y(z)); } } if (values[0]) values[0].val.textContent += `  bei ${label(t[i])}`; };
    remote.go = go;
    const off = () => { line.style.display = 'none'; for (const v of values) { v.mark.style.display = 'none'; v.val.textContent = ''; } };
    const paint = () => { brush.setAttribute('width', sel ? x(sel[1]) - x(sel[0]) : 0); if (sel) brush.setAttribute('x', x(sel[0])); };
    const choose = (i, j) => { sel = Math.abs(j - i) >= 3 ? [Math.min(i, j), Math.max(i, j)] : null; paint(); pick(sel); };
    const at = e => { const v = (e.clientX - g.getBoundingClientRect().left - X0) / w * t[n - 1]; let a = 0, b = n - 1; while (b - a > 1) { const m = (a + b) >> 1; if (t[m] <= v) a = m; else b = m; } return v - t[a] < t[b] - v ? a : b; };
    g.addEventListener('pointerdown', e => { if (e.button === 0) { start = at(e); g.setPointerCapture(e.pointerId); } });
    g.addEventListener('pointermove', e => { const i = at(e); go(i); if (start != null && Math.abs(i - start) >= 3) choose(start, i); });
    g.addEventListener('pointerup', e => { if (start != null && Math.abs(at(e) - start) < 3 && sel) choose(0, 0); start = null; });
    g.addEventListener('pointercancel', () => { start = null; });
    g.addEventListener('pointerleave', () => { if (start == null) off(); }); g.addEventListener('blur', off);
    let anchor = null;
    g.addEventListener('keydown', e => {
      if (e.key === 'Escape') { anchor = null; return choose(0, 0); }
      const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (!d) return; e.preventDefault();
      if (e.shiftKey) anchor ??= cur; else anchor = null;
      go(Math.max(0, Math.min(n - 1, cur + d * Math.max(1, Math.round(n / 100))))); if (e.shiftKey) choose(anchor, cur);
    });
    paint(); return g;
  }, { class: 'plot' });
}

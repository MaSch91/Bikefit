// Kleine SVG-Diagramme ohne Fremdbibliothek. Alle Texte laufen über textContent.
export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(3).filter(k => k != null && k !== false));
  return el;
}
function s(tag, props = {}, text) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(props)) el.setAttribute(k, v);
  if (text != null) el.textContent = text;
  return el;
}
export const num = (v, digits = 0) => v == null ? '–' :
  v.toLocaleString('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: digits });
export const day = (iso, year) => new Date(iso + 'T12:00').toLocaleDateString('de-DE',
  { day: 'numeric', month: 'short', ...(year && { year: 'numeric' }) });

const tip = () => document.getElementById('tip');
function showTip(x, y, title, rows) {
  const t = tip();
  t.replaceChildren(h('strong', {}, title), ...rows.map(r =>
    h('div', {}, r.color && h('i', { style: `background:${r.color}` }), h('b', {}, r.value), h('span', {}, r.name))));
  t.hidden = false;
  const b = t.getBoundingClientRect();
  t.style.left = Math.max(8, Math.min(x + 14, innerWidth - b.width - 8)) + 'px';
  t.style.top = Math.max(8, y - b.height - 12) + 'px';
}
export const hideTip = () => { tip().hidden = true; };

// whole: Achse zeigt nur ganze Zahlen, dann darf kein Schritt wie 2,5 entstehen.
function ticks(lo, hi, whole, n = 4) {
  if (hi <= lo) hi = lo + 1;
  const raw = (hi - lo) / n, p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(m => m * p).find(v => v >= raw * .999 && (!whole || Number.isInteger(v))) || 1;
  const out = [];
  for (let v = Math.floor(lo / step + 1e-9) * step; ; v += step) { out.push(+v.toFixed(6)); if (v >= hi - 1e-9) break; }
  return out;
}

export function card(title, sub, body, { wide, table } = {}) {
  const box = h('section', { class: 'card' + (wide ? ' wide' : '') });
  let open = false;
  const btn = table && h('button', { 'aria-pressed': 'false', onclick() {
    open = !open; hideTip();
    btn.textContent = open ? 'Diagramm' : 'Tabelle'; btn.setAttribute('aria-pressed', open);
    body.hidden = open; tab.hidden = !open;
    if (open && !tab.firstChild) tab.append(makeTable(table()));
  } }, 'Tabelle');
  const tab = h('div', { class: 'scroll', tabindex: 0, hidden: true });
  box.append(h('div', { class: 'head' }, h('div', {}, h('h3', {}, title), sub && h('p', { class: 'muted small' }, sub)), btn), body, tab);
  return box;
}
export function makeTable({ head, rows }) {
  return h('table', {}, h('thead', {}, h('tr', {}, head.map(c => h('th', { scope: 'col' }, c)))),
    h('tbody', {}, rows.map(r => h('tr', {}, r.map(c => h('td', {}, c ?? '–'))))));
}

// Zeichnet neu, sobald sich die Breite ändert.
function responsive(label, draw) {
  const box = h('div', { role: 'group', 'aria-label': label });
  let last = 0;
  new ResizeObserver(([e]) => {
    const w = Math.round(e.contentRect.width);
    if (w && w !== last) { last = w; box.replaceChildren(draw(w)); }
  }).observe(box);
  return box;
}
const swatch = (list, cls) => list.length > 1 && h('div', { class: 'legend' },
  list.map(x => h('span', {}, h('i', { class: cls, style: `background:${x.color}` }), x.name)));

/* opt: title, sub, x[], label(x), series[{name,color,values,area,dots}], band{name,low,high}, refs[{name,value}],
   fmt, zero, bars (gestapelt), flip (kleiner ist besser, Achse gedreht) */
export function chart(opt) {
  const { x, series, band, refs = [], fmt = v => num(v), label = v => day(v), tipLabel = v => day(v, true) } = opt;
  const stacked = opt.bars;
  let all = stacked ? x.map((_, i) => series.reduce((a, r) => a + (r.values[i] || 0), 0)) : series.flatMap(r => r.values);
  if (!all.some(v => v != null && (!stacked || v))) return card(opt.title, opt.sub, h('p', { class: 'muted' }, opt.none || 'Noch keine Daten im Zeitraum.'), opt);
  if (band) all = all.concat(band.low, band.high);
  all = all.concat(refs.map(r => r.value)).filter(v => v != null);
  if (stacked || opt.zero) all.push(0);
  const tk = ticks(Math.min(...all), Math.max(...all), fmt(.4) === fmt(0)), lo = tk[0], hi = tk.at(-1);
  const rowsAt = i => [
    ...series.map(r => ({ name: r.name, color: r.color, v: r.values[i] })).filter(r => r.v != null && (!stacked || r.v)).map(r => ({ ...r, value: fmt(r.v) })),
    ...(stacked && series.length > 1 ? [{ name: 'Gesamt', value: fmt(all[i]) }] : []),
    ...(band && band.low[i] != null ? [{ name: band.name, value: `${fmt(band.low[i])} bis ${fmt(band.high[i])}` }] : []),
    ...refs.map(r => ({ name: r.name, value: fmt(r.value) }))];

  const plot = responsive(opt.title, W => {
    const H = 220, L = Math.max(...tk.map(t => fmt(t).length)) * 7 + 10, R = 8, T = 18, B = 24, w = W - L - R, ht = H - T - B;
    const y = v => { const f = (v - lo) / (hi - lo); return T + ht * (opt.flip ? f : 1 - f); };
    const band_ = w / x.length;
    // Datumsachsen sind zeitgetreu, auch wenn Einheiten unregelmäßig liegen.
    const time = opt.label ? null : x.map(v => Date.parse(v)), range = time && time.at(-1) - time[0];
    const px = i => stacked ? L + band_ * (i + .5) : x.length < 2 || range === 0 ? L + w / 2 : L + w * (time ? (time[i] - time[0]) / range : i / (x.length - 1));
    const g = s('svg', { viewBox: `0 0 ${W} ${H}`, height: H, tabindex: 0, role: 'img', 'aria-label': `${opt.title}. Pfeiltasten zeigen Einzelwerte.` });
    for (const t of tk) {
      g.append(s('line', { x1: L, x2: W - R, y1: y(t), y2: y(t), stroke: t === 0 ? 'var(--axis)' : 'var(--grid)' }),
        s('text', { x: L - 8, y: y(t) + 4, 'text-anchor': 'end' }, fmt(t)));
    }
    const gap = opt.label ? 48 : 84;
    for (let i = x.length - 1, edge = Infinity; i >= 0; i--) {
      if (edge - px(i) < gap || (!stacked && x.length > 1 && !opt.label && px(i) < L + 14)) continue;
      edge = px(i);
      g.append(s('text', { x: edge, y: H - 4, 'text-anchor': !stacked && x.length > 1 && i === x.length - 1 ? 'end' : 'middle' }, label(x[i])));
    }
    const path = vals => { let d = '', pen = false; vals.forEach((v, i) => { if (v == null) { pen = false; return; } d += `${pen ? 'L' : 'M'}${px(i).toFixed(1)},${y(v).toFixed(1)}`; pen = true; }); return d; };
    if (band) {
      const run = []; const flush = () => { if (run.length > 1) g.append(s('path', { d: 'M' + run.map(i => `${px(i)},${y(band.high[i])}`).join('L') + 'L' + run.slice().reverse().map(i => `${px(i)},${y(band.low[i])}`).join('L') + 'Z', fill: 'var(--rest)', opacity: .22 })); run.length = 0; };
      x.forEach((_, i) => band.low[i] == null ? flush() : run.push(i)); flush();
    }
    const hits = [];
    if (stacked) {
      const bw = Math.min(24, Math.max(2, band_ - 2));
      x.forEach((_, i) => {
        let sum = 0; const group = s('g');
        const parts = series.filter(r => r.values[i] > 0);
        parts.forEach((r, k) => {
          const y1 = y(sum), y0 = y(sum += r.values[i]), top = k === parts.length - 1, X = px(i) - bw / 2;
          const hh = Math.max(.5, y1 - y0 - (k ? 2 : 0)), yb = y1 - (k ? 2 : 0), c = top ? Math.min(4, hh, bw / 2) : 0;
          group.append(s('path', { fill: r.color, d: `M${X},${yb}V${yb - hh + c}q0,${-c} ${c},${-c}h${bw - 2 * c}q${c},0 ${c},${c}V${yb}Z` }));
        });
        g.append(group); hits.push(group);
      });
    }
    refs.forEach(r => g.append(s('line', { x1: L, x2: W - R, y1: y(r.value), y2: y(r.value), stroke: 'var(--ink2)', 'stroke-width': 1.5, 'stroke-dasharray': '6 4' })));
    if (!stacked) for (const r of series) {
      if (r.dots) r.values.forEach((v, i) => v != null && g.append(s('circle', { cx: px(i), cy: y(v), r: 4, fill: r.color, stroke: 'var(--surface)', 'stroke-width': 2 })));
      else {
        if (r.area) { const idx = r.values.map((v, i) => v == null ? -1 : i).filter(i => i >= 0); if (idx.length > 1) g.append(s('path', { d: 'M' + idx.map(i => `${px(i)},${y(r.values[i])}`).join('L') + `L${px(idx.at(-1))},${y(Math.max(lo, 0))}L${px(idx[0])},${y(Math.max(lo, 0))}Z`, fill: r.color, opacity: .1 })); }
        g.append(s('path', { d: path(r.values), fill: 'none', stroke: r.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
        // Einzelne Werte zwischen Lücken wären als Linie unsichtbar.
        r.values.forEach((v, i) => v != null && r.values[i - 1] == null && r.values[i + 1] == null && g.append(s('circle', { cx: px(i), cy: y(v), r: 2.5, fill: r.color })));
      }
    }
    refs.forEach(r => g.append(s('text', { x: W - R, y: y(r.value) - 5, 'text-anchor': 'end', class: 'ref' }, `${r.name} ${fmt(r.value)}`)));
    const cross = s('line', { y1: T, y2: T + ht, stroke: 'var(--ink2)', visibility: 'hidden' }); g.append(cross);
    const useful = x.map((_, i) => i).filter(i => stacked || band || series.some(r => r.values[i] != null));
    let cur = -1;
    const show = i => {
      cur = i; const box = g.getBoundingClientRect();
      if (stacked) hits.forEach((e, k) => e.setAttribute('opacity', k === i ? 1 : .55));
      else { cross.setAttribute('x1', px(i)); cross.setAttribute('x2', px(i)); cross.setAttribute('visibility', 'visible'); }
      const rows = rowsAt(i);
      showTip(box.left + px(i), box.top + T + 30, tipLabel(x[i]), rows.length ? rows : [{ name: 'Keine Daten', value: '' }]);
    };
    const clear = () => { hideTip(); cross.setAttribute('visibility', 'hidden'); hits.forEach(e => e.removeAttribute('opacity')); };
    g.addEventListener('pointermove', e => {
      const X = e.clientX - g.getBoundingClientRect().left;
      show(useful.reduce((a, i) => Math.abs(px(i) - X) < Math.abs(px(a) - X) ? i : a, useful[0]));
    });
    g.addEventListener('pointerleave', clear); g.addEventListener('blur', clear);
    g.addEventListener('keydown', e => {
      const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (!step) return;
      e.preventDefault(); const at = useful.indexOf(cur);
      show(useful[at < 0 ? useful.length - 1 : Math.max(0, Math.min(useful.length - 1, at + step))]);
    });
    return g;
  });
  const keys = [...series, ...(band ? [{ name: band.name, color: 'color-mix(in srgb,var(--rest) 35%,transparent)' }] : [])];
  const table = () => ({
    head: [opt.xName || 'Datum', ...series.map(r => r.name), ...(band ? [band.name] : []), ...refs.map(r => r.name)],
    rows: x.map((v, i) => [tipLabel(v), ...series.map(r => r.values[i] == null ? '–' : fmt(r.values[i])),
      ...(band ? [band.low[i] == null ? '–' : `${fmt(band.low[i])} bis ${fmt(band.high[i])}`] : []), ...refs.map(r => fmt(r.value))]).reverse(),
  });
  return card(opt.title, opt.sub, h('div', {}, swatch(keys, stacked ? 'box' : ''), plot), { wide: opt.wide, table });
}

export function segments(title, sub, parts, opt = {}) {
  const total = parts.reduce((a, p) => a + p.value, 0);
  const text = p => `${num(p.value / total * 100)} %`;
  const bar = h('div', { class: 'seg' }, parts.filter(p => p.value > 0).map(p => {
    const say = e => { const b = e.currentTarget.getBoundingClientRect(); showTip(b.left, b.top, p.name, [{ name: p.detail, value: text(p) }]); };
    return h('div', { style: `flex:${p.value} 1 0;background:${p.color};color:${p.ink || '#fff'}`, tabindex: 0, 'aria-label': `${p.name}: ${text(p)}, ${p.detail}`, onpointermove: say, onfocus: say, onpointerleave: hideTip, onblur: hideTip }, p.value / total > .09 ? text(p) : '');
  }));
  return card(title, sub, h('div', {}, swatch(parts, 'box'), bar), { ...opt, table: () => ({ head: ['Bereich', 'Anteil', 'Zeit'], rows: parts.map(p => [p.name, text(p), p.detail]) }) });
}

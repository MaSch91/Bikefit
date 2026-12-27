// Muster: den morgigen Tag durchspielen, eigene Zusammenhänge erkunden, die typische Woche sehen.
import { h, s, num, day, panel, choice, scale, scatter, responsive, showTip, hideTip } from './charts.js';
import * as S from './stats.js';
import * as I from './insight.js';
import { hours, time, signed } from './ui.js';

const FMT = { hrv: v => num(v) + ' ms', rhr: v => num(v, 1) + ' bpm', stress: v => num(v), run: v => num(v, 2), ride: v => num(v, 2) };
const FACT = { sleep: hours, deep: hours, rem: hours, bed: time, steps: v => num(v) };
const state = { cell: null, day: 'load' };

// ---------- Morgen durchspielen ----------
function simulator(data) {
  const days = data.days, today = days.at(-1), models = { score: I.morningModel(days, 'score'), hrv: I.morningModel(days, 'hrv'), rhr: I.morningModel(days, 'rhr') };
  const good = k => models[k] && models[k].skill >= .05;
  if (!good('score') && !good('hrv')) return null;
  const list = k => days.slice(-181).map(r => r[k]).filter(v => v != null), sl = list('sleep_h'), ld = list('load');
  // Nur im Rahmen dessen, was schon vorkam. Darüber hinaus wäre die Rechnung geraten.
  const lim = { sleep: [Math.floor(I.quantile(sl, .02) * 4) / 4, Math.ceil(I.quantile(sl, .98) * 4) / 4], load: [Math.round(today.load), Math.max(Math.round(today.load) + 20, Math.ceil(I.quantile(ld, .98) / 5) * 5)] };
  const goal = data.target ? (data.target[0] + data.target[1]) / 2 : S.mean(ld), clip = (v, [a, b]) => Math.min(b, Math.max(a, v));
  const now = { load: clip(Math.round(goal / 5) * 5, lim.load), sleep: clip(Math.round(S.mean(sl.slice(-28)) * 4) / 4, lim.sleep) };
  const head = h('div', { class: 'num', 'aria-live': 'polite' }), rangeText = h('p', { class: 'why' }), scales = h('div', { class: 'scales' });
  const hist = k => days.slice(-61).map(r => r[k]).filter(v => v != null);
  const paint = () => {
    const at = k => models[k].predict(now.load, now.sleep), lead = good('score') ? 'score' : 'hrv', v = lead === 'score' ? clip(at(lead), [0, 100]) : at(lead), e = models[lead].half;
    head.textContent = num(v);
    rangeText.textContent = `In zwei von drei Fällen landest du zwischen ${num(Math.max(0, v - e))} und ${num(lead === 'score' ? Math.min(100, v + e) : v + e)}.`;
    const form = S.forecast(days.slice(0, -1), [now.load, 0]).at(-1).form;
    scales.replaceChildren(h('div', { class: 'label' }, h('span', {}, 'Morgen früh gegen deine letzten 60 Tage'), h('span', {}, 'rechts ist besser')),
      ...[['hrv', data.hrv_kind === 'hrv_rmssd' ? 'HRV (rMSSD)' : 'HRV (SDNN)', false], ['rhr', 'Ruhepuls', true]].map(([k, name, lowBetter]) => {
        if (!good(k)) return h('div', { class: 'scale' }, h('div', { class: 'scale-top' }, h('span', {}, name)), h('p', {}, 'Lässt sich aus Last und Schlaf bei dir nicht verlässlich vorhersagen.'));
        const p = at(k), w = models[k].half; return scale({ name, value: p, fmt: FMT[k], hist: hist(k), low: p - w, high: p + w, lowBetter, note: `Wahrscheinlich ${FMT[k](p - w)} bis ${FMT[k](p + w)}` });
      }), h('div', { class: 'scale' }, h('div', { class: 'scale-top' }, h('span', {}, 'Form'), h('b', {}, signed(form))), h('p', {}, 'Direkt berechnet, ohne Unsicherheit')));
  };
  const slider = (key, label, fmt, step) => {
    const out = h('b', {}, fmt(now[key])), [a, b] = lim[key], fill = v => `--p:${(v - a) / (b - a) * 100}%`;
    const input = h('input', { type: 'range', min: a, max: b, step, value: now[key], 'aria-valuetext': fmt(now[key]), style: fill(now[key]), oninput() { now[key] = +input.value; out.textContent = fmt(now[key]); input.setAttribute('aria-valuetext', fmt(now[key])); input.style.cssText = fill(now[key]); paint(); } });
    return h('label', { class: 'slide' }, h('span', {}, label), out, input);
  };
  const m = models.hrv, learn = good('hrv') ? [m.sleep.clear && `Eine Stunde mehr Schlaf: HRV ${signed(m.sleep.per, 1)} ms`, m.load.clear && `50 Punkte mehr Last: HRV ${signed(m.load.per * 50, 1)} ms`].filter(Boolean) : [];
  paint();
  return h('div', { class: 'hero' }, h('div', {}, h('h2', { class: 'ask' }, 'Wie wird dein Morgen?'), h('div', { class: 'score' }, head, h('div', {}, h('p', { class: 'label' }, good('score') ? 'Erwartete Recovery morgen' : 'Erwartete HRV in ms'), rangeText)),
    h('div', { class: 'sliders' }, slider('load', 'Last heute', v => num(v), 1), slider('sleep', 'Schlaf heute Nacht', hours, .25)),
    learn.length > 0 && h('p', { class: 'label learn' }, 'In deinen Daten: ' + learn.join('. ') + '.')), scales);
}

// ---------- Zusammenhänge ----------
function explorer(data) {
  const cells = I.matrix(data.days, data.activities), rows = Object.keys(I.FACTORS).filter(f => cells.some(c => c.factor === f && c.r != null)), cols = Object.keys(I.TARGETS).filter(t => cells.some(c => c.target === t && c.r != null));
  if (!rows.length) return panel('Was hängt bei dir zusammen?', null, h('p', { class: 'empty' }, 'Dafür braucht es mindestens 30 Tage mit Messwerten.'));
  const tested = cells.filter(c => c.r != null), clear = tested.filter(c => c.clear).sort((a, b) => Math.abs(b.r) - Math.abs(a.r)), detail = h('div', { class: 'detail' });
  const name = c => `${I.FACTORS[c.factor][0]} und ${I.TARGETS[c.target]}`;
  const show = c => {
    state.cell = c.factor + c.target;
    for (const b of table.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.k === state.cell));
    const split = S.median(c.points.map(p => p.x)), lo = c.points.filter(p => p.x < split), hi = c.points.filter(p => p.x >= split), low = S.mean(lo.map(p => p.y)), high = S.mean(hi.map(p => p.y)), fx = FACT[c.factor] || (v => num(v)), fy = FMT[c.target];
    detail.replaceChildren(h('h4', {}, name(c)), h('p', { class: 'sub' }, c.clear ? `Deutlich: An Tagen ab ${fx(split)} sind es im Schnitt ${fy(high)}, darunter ${fy(low)}. ${c.n} Tage.` : `Kein klarer Zusammenhang in ${c.n} Tagen. Der Unterschied kann Zufall sein.`), low == null || high == null ? '' : scatter({ points: c.points, split, low, high, fx, fy, xName: I.FACTORS[c.factor][0], yName: I.TARGETS[c.target] }));
  };
  const cell = c => {
    if (c.r == null) return h('td', {}, h('span', { class: 'none', title: 'Zu wenig Daten' }, '–'));
    const size = 8 + 26 * Math.min(1, Math.abs(c.r) / .7), b = h('button', { class: 'dotcell' + (c.clear ? '' : ' vague'), 'aria-pressed': 'false', 'aria-label': `${name(c)}: ${c.clear ? c.r > 0 ? 'steigt mit' : 'sinkt mit' : 'kein klarer Zusammenhang'}, Korrelation ${num(c.r, 2)}`, onclick: () => show(c), onpointerenter: e => { if (e.pointerType !== 'mouse') return; const r = b.getBoundingClientRect(); showTip(r.left + r.width / 2, r.top, name(c), [{ value: num(c.r, 2), name: c.clear ? 'Korrelation' : 'Korrelation, unklar' }]); }, onpointerleave: hideTip }, h('i', { class: c.r > 0 ? 'up' : 'down', style: `width:${size}px;height:${size}px` }));
    b.dataset.k = c.factor + c.target; return h('td', {}, b);
  };
  const table = h('table', { class: 'matrix' }, h('thead', {}, h('tr', {}, h('th', {}, h('span', { class: 'sr' }, 'Einfluss')), cols.map(t => h('th', { scope: 'col' }, I.TARGETS[t].replace('Effizienz ', 'Eff. ').replace(' am Tag', ''))))), h('tbody', {}, rows.map(f => h('tr', {}, h('th', { scope: 'row' }, I.FACTORS[f][0]), cols.map(t => cell(cells.find(c => c.factor === f && c.target === t)))))));
  show(tested.find(c => c.factor + c.target === state.cell) || clear[0] || tested[0]);
  return panel('Was hängt bei dir zusammen?', `${tested.length} Paare aus dem letzten Jahr geprüft, ${clear.length} sind deutlich. Tippe auf einen Punkt.`, h('div', { class: 'explore' }, h('div', {}, table, h('p', { class: 'key' }, h('span', {}, h('i', { class: 'up' }), 'steigt gemeinsam'), h('span', {}, h('i', { class: 'down' }), 'läuft gegeneinander'), h('span', {}, h('i', { class: 'up vague' }), 'blass: kann Zufall sein'))), detail), { wide: true, table: () => ({ head: ['Einfluss', 'Ziel', 'Korrelation', 'Tage', 'Deutlich'], rows: tested.map(c => [I.FACTORS[c.factor][0], I.TARGETS[c.target], num(c.r, 2), num(c.n), c.clear ? 'ja' : 'nein']) }) });
}

// ---------- Typische Woche ----------
const NAMES = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
const KEYS = { load: ['Last', v => num(v), 'trainierst du am meisten', 'am wenigsten'], sleep_h: ['Schlaf', hours, 'schläfst du am längsten', 'am kürzesten'], hrv: ['HRV', FMT.hrv, 'ist deine HRV am höchsten', 'am niedrigsten'], rhr: ['Ruhepuls', FMT.rhr, 'ist dein Ruhepuls am höchsten', 'am niedrigsten'], score: ['Recovery', v => num(v), 'bist du am besten erholt', 'am wenigsten'] };
function rhythm(data) {
  const holder = h('div', { class: 'wide slot' }), used = Object.keys(KEYS).filter(k => data.days.filter(r => r[k] != null).length >= 28);
  const paint = () => {
    const [name, fmt, most, least] = KEYS[state.day], w = I.weekdays(data.days, state.day), order = w.map((x, i) => ({ ...x, i })).filter(x => x.mean != null).sort((a, b) => b.mean - a.mean), all = w.flatMap(x => x.points.map(p => p.v)), lo = state.day === 'load' ? 0 : I.quantile(all, .01), hi = I.quantile(all, .99);
    const plot = responsive(W => {
      const H = 230, T = 26, B = 24, col = W / 7, y = v => T + (H - T - B) * (1 - (Math.max(lo, Math.min(hi, v)) - lo) / (hi - lo || 1)), g = s('svg', { viewBox: `0 0 ${W} ${H}`, height: H, role: 'img', 'aria-label': `${name} je Wochentag. ${order.map(o => `${NAMES[o.i]} ${fmt(o.mean)}`).join(', ')}` });
      w.forEach((x, i) => {
        const cx = col * (i + .5), best = i === order[0].i;
        x.points.forEach((p, k) => g.append(s('circle', { cx: cx + (k * 7919 % 100 / 100 - .5) * col * .6, cy: y(p.v), r: 3, class: 'spot' })));
        if (x.mean != null) g.append(s('line', { x1: cx - col * .36, x2: cx + col * .36, y1: y(x.mean), y2: y(x.mean), class: 'group' }), s('text', { x: cx, y: 12, 'text-anchor': 'middle', class: best ? 'strong' : '' }, fmt(x.mean)));
        g.append(s('text', { x: cx, y: H - 4, 'text-anchor': 'middle', class: best ? 'strong' : '' }, W < 600 ? NAMES[i].slice(0, 2) : NAMES[i]));
      });
      return g;
    }, { class: 'plot still' });
    holder.replaceChildren(panel(`${NAMES[order[0].i]}s ${most}, ${NAMES[order.at(-1).i].toLowerCase()}s ${least}`, 'Letzte 26 Wochen, jeder Punkt ein Tag, der Strich ist der Schnitt', plot, { head: choice('Messgröße', used.map(k => [k, KEYS[k][0]]), state.day, k => { state.day = k; paint(); holder.querySelector('[aria-pressed=true]').focus({ preventScroll: true }); }), table: () => ({ head: ['Wochentag', name, 'Tage'], rows: w.map((x, i) => [NAMES[i], x.mean == null ? '–' : fmt(x.mean), num(x.points.length)]) }) }));
  };
  if (!used.length) return null;
  if (!used.includes(state.day)) state.day = used[0];
  paint(); return holder;
}

export function muster(data) {
  const band = simulator(data);
  return { band: band || h('p', { class: 'why nomodel' }, 'Eine Vorhersage für morgen erscheint, sobald rund 80 Tage mit Schlaf und HRV vorliegen und Last und Schlaf deine Werte erkennbar beeinflussen.'),
    body: [h('div', { class: 'grid' }, explorer(data), rhythm(data)), h('p', { class: 'sub foot' }, 'Alles hier sind Zusammenhänge in deinen eigenen Daten, keine Beweise für Ursachen und keine medizinische Einschätzung.')] };
}

// Rückblick als Folge von Bildern: Woche, Monat oder Jahr. Läuft von selbst, hält auf Wunsch an.
import { h, s, num, day } from './charts.js';
import * as S from './stats.js';
import { period, recap } from './insight.js';
import { SPORT, COLORS, clock, hours, signed } from './ui.js';

const calm = () => matchMedia('(prefers-reduced-motion:reduce)').matches;
/** Zählt hoch. Im Text steht das Ergebnis sofort, falls Animationen aus sind. */
function count(value, fmt = v => num(v)) {
  const el = h('b', { class: 'big', 'aria-hidden': 'true' }, fmt(value)), both = h('span', {}, el, h('span', { class: 'sr' }, fmt(value)));
  if (calm()) return both;
  const t0 = performance.now(), step = now => { const p = Math.min(1, (now - t0) / 1100); el.textContent = fmt(value * (1 - (1 - p) ** 4)); if (p < 1 && (el.isConnected || now - t0 < 200)) requestAnimationFrame(step); };
  requestAnimationFrame(step); return both;
}

function hoursArt(r) {
  const list = Object.entries(r.sports).sort((a, b) => b[1].sec - a[1].sec), top = list[0][1].sec;
  return h('ul', { class: 'orbs' }, list.map(([k, v], i) => { const d = 44 + 116 * Math.sqrt(v.sec / top); return h('li', { style: `animation-delay:${i * 90}ms` }, h('i', { style: `--d:${d}px;background:${COLORS[k]}` }), h('b', {}, clock(v.sec)), h('span', {}, SPORT[k][0])); }));
}
function ridge(rows, key, color, only) {
  const v = rows.map(r => r[key] ?? 0), max = Math.max(...v, 1), W = 600, H = 170, g = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'storyart', preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  const w = W / v.length; v.forEach((x, i) => g.append(s('rect', { x: i * w + (w > 6 ? 2 : 0), width: Math.max(1, w - (w > 6 ? 4 : 0)), y: H - (H - 4) * x / max, height: (H - 4) * x / max, rx: Math.min(4, w / 4), fill: only && rows[i].date !== only ? 'var(--sky-line)' : color, class: 'rise', style: `animation-delay:${Math.round(i / v.length * 500)}ms` })));
  return g;
}

function cards(data, p) {
  const r = recap(data, p), out = [], add = (kicker, big, text, art) => out.push({ kicker, big, text, art });
  if (!r.acts.length) return [{ kicker: 'Keine Einheit', big: () => h('b', { class: 'big' }, 'Pause'), text: 'In diesem Zeitraum ist nichts aufgezeichnet.' }];
  const diff = r.before ? (r.sec / r.before - 1) * 100 : null;
  add('So viel warst du unterwegs', () => count(r.sec, clock), diff == null ? `${r.acts.length} Einheiten an ${r.active} Tagen.` : `${r.acts.length} Einheiten an ${r.active} Tagen. ${Math.abs(diff) < 3 ? `Etwa so viel wie ${p.than}.` : `Das sind ${num(Math.abs(diff))} % ${diff > 0 ? 'mehr' : 'weniger'} als ${p.than}.`}`, () => hoursArt(r));
  if (r.km >= 1) add('Zurückgelegt', () => h('span', {}, count(r.km), h('small', {}, ' km')), [r.up >= 50 && `Dabei ging es ${num(r.up)} Meter bergauf${r.up >= 8849 ? `, das ist ${num(r.up / 8849, 1)}-mal der Mount Everest` : ''}.`, r.longest?.distance && `Am weitesten kamst du am ${day(r.longest.date)} mit ${num(r.longest.distance / 1000, 1)} km.`].filter(Boolean).join(' '), () => ridge(r.days, 'load', 'var(--plan)'));
  const a = r.hardest; add('Deine härteste Einheit', () => h('b', { class: 'big name' }, a.name || SPORT[a.sport][0]), `${day(a.date, { weekday: 'long', month: 'long' })}. ${clock(a.duration)}${a.distance ? `, ${num(a.distance / 1000, 1)} km` : ''}, Last ${num(a.load)}.`, () => ridge(r.days, 'load', COLORS[a.sport], a.date));
  if (r.bestDay && r.bestDay !== r.worstDay) add('Am besten erholt', () => h('span', {}, count(r.bestDay.score), h('small', {}, ' von 100')), `Das war am ${day(r.bestDay.date, { weekday: 'long', month: 'long' })}. Am schwersten fiel der ${day(r.worstDay.date, { month: 'long' })} mit ${num(r.worstDay.score)}.`, () => ridge(r.days, 'score', '#3fcf6a'));
  if (r.nights >= 4) { const miss = data.sleep_need - r.sleep; add('Geschlafen hast du', () => h('span', {}, count(r.sleep, hours), h('small', {}, ' pro Nacht')), miss > .15 ? `Pro Nacht fehlten dir ${hours(miss)} zu deinem Bedarf von ${hours(data.sleep_need)}.` : `Damit hast du deinen Bedarf von ${hours(data.sleep_need)} gedeckt.`, () => ridge(r.days, 'sleep_h', '#8fa8e8')); }
  if (r.fitness) { const d = r.fitness[1] - r.fitness[0]; add('Deine Fitness', () => h('span', {}, count(r.fitness[1]), h('small', {}, ` ${signed(d, 1)}`)), `${d > 1 ? 'Du bist fitter als am Anfang.' : d < -1 ? 'Etwas weniger als am Anfang. Nach einer Entlastung ist das normal.' : 'Stabil gehalten.'}${r.streak >= 3 ? ` Deine längste Serie: ${r.streak} Tage hintereinander aktiv.` : ''}`, () => ridge(r.days, 'ctl', 'var(--fit)')); }
  out.last = r; return out;
}

/** Zeichnet den Rückblick als Bild. Es entsteht im Browser und verlässt das Gerät nicht. */
async function picture(p, r) {
  await document.fonts.ready;
  const c = document.createElement('canvas'), W = c.width = 1080, H = c.height = 1350, x = c.getContext('2d'), root = getComputedStyle(document.documentElement), col = v => v.startsWith('var') ? root.getPropertyValue(v.slice(4, -1)).trim() : v;
  x.fillStyle = '#0d3038'; x.fillRect(0, 0, W, H);
  const txt = (t, px, py, size, weight = 500, color = '#eaf3f4', max = W - 160) => { x.font = `${weight} ${size}px Archivo, sans-serif`; x.fillStyle = color; x.fillText(t, px, py, max); };
  txt(p.title, 80, 150, 76, 750); txt(`${day(p.from)} bis ${day(p.to, { year: 'numeric' })}`, 80, 205, 34, 450, '#a3bcc1');
  txt(clock(r.sec), 80, 420, 170, 760); txt(`${r.acts.length} Einheiten an ${r.active} Tagen`, 80, 480, 38, 450, '#a3bcc1');
  const facts = [[`${num(r.km)} km`, 'Distanz'], [`${num(r.up)} m`, 'Höhenmeter'], [r.sleep ? hours(r.sleep) : '–', 'Schlaf pro Nacht'], [r.fitness ? num(r.fitness[1]) : '–', 'Fitness']];
  facts.forEach(([v, n], i) => { const px = 80 + i % 2 * 480, py = 640 + Math.floor(i / 2) * 160; txt(v, px, py, 72, 700, '#eaf3f4', 420); txt(n, px, py + 44, 32, 450, '#a3bcc1', 420); });
  let px = 80; const total = r.sec; for (const [k, v] of Object.entries(r.sports).sort((a, b) => b[1].sec - a[1].sec)) { const w = (W - 160) * v.sec / total; x.fillStyle = col(COLORS[k]); x.fillRect(px, 890, Math.max(2, w - 6), 26); px += w; }
  px = 80; for (const [k] of Object.entries(r.sports).sort((a, b) => b[1].sec - a[1].sec)) { x.fillStyle = col(COLORS[k]); x.beginPath(); x.arc(px + 11, 960, 11, 0, 7); x.fill(); txt(SPORT[k][0], px + 32, 970, 30, 450, '#a3bcc1'); px += 32 + x.measureText(SPORT[k][0]).width + 36; }
  const v = r.days.map(d => d.load), max = Math.max(...v, 1), w = W / v.length; x.fillStyle = '#3d8492'; v.forEach((l, i) => x.fillRect(i * w, H - 280 * l / max, Math.max(1, w - (w > 6 ? 4 : 0)), 280 * l / max));
  const blob = await new Promise(done => c.toBlob(done, 'image/png')), url = URL.createObjectURL(blob), a = h('a', { href: url, download: `rueckblick-${p.from}.png` }); a.click(); setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function openStory(data, kind) {
  const p = period(kind, data.today), list = cards(data, p), bars = list.map(() => h('i', {}, h('b')));
  let i = 0, paused = calm();
  const stage = h('div', { class: 'stage', 'aria-live': 'polite' }), hold = h('button', { onclick() { pause(!paused); } }), box = h('dialog', { class: 'story', 'aria-label': p.title });
  const pause = v => { paused = v; box.classList.toggle('paused', v); hold.textContent = v ? 'Abspielen' : 'Anhalten'; };
  const show = n => {
    if (n >= list.length) { i = list.length - 1; pause(true); return; }
    i = Math.max(0, n); const c = list[i];
    bars.forEach((b, k) => { b.className = k < i ? 'full' : ''; }); void bars[i].offsetWidth; bars[i].className = 'live';
    prev.disabled = i === 0; next.disabled = i === list.length - 1;
    stage.replaceChildren(h('p', { class: 'kicker' }, c.kicker), h('p', { class: 'bigline' }, c.big()), h('p', { class: 'tell' }, c.text), c.art && h('div', { class: 'art' }, c.art()));
  };
  const prev = h('button', { onclick: () => show(i - 1) }, 'Zurück'), next = h('button', { class: 'main', onclick: () => show(i + 1) }, 'Weiter'), close = () => box.close();
  bars.forEach(b => b.addEventListener('animationend', () => { if (!paused) show(i + 1); }));
  box.append(h('div', { class: 'storybox' }, h('div', { class: 'bars', 'aria-hidden': 'true' }, bars), h('div', { class: 'storyhead' }, h('div', {}, h('h2', {}, p.title), h('p', {}, `${day(p.from)} bis ${day(p.to, { year: 'numeric' })}`)), h('button', { class: 'close', 'aria-label': 'Schließen', onclick: close }, '×')), stage,
    h('div', { class: 'storyfoot' }, prev, next, hold, list.last && h('button', { onclick() { pause(true); picture(p, list.last); } }, 'Als Bild sichern'))));
  box.addEventListener('keydown', e => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (d) { e.preventDefault(); show(Math.min(list.length - 1, i + d)); } });
  let x0 = null; stage.addEventListener('pointerdown', e => { x0 = e.clientX; }); stage.addEventListener('pointerup', e => { if (x0 != null && Math.abs(e.clientX - x0) > 50) show(Math.min(list.length - 1, i + (e.clientX < x0 ? 1 : -1))); x0 = null; });
  const gone = () => box.close(); addEventListener('hashchange', gone);
  box.addEventListener('close', () => { removeEventListener('hashchange', gone); box.remove(); });
  document.body.append(box); box.showModal(); pause(paused); show(0); next.focus();
}
export const storyBar = data => h('div', { class: 'storybar' }, h('span', {}, 'Rückblick ansehen'), ['week', 'month', 'year'].map(k => h('button', { onclick: () => openStory(data, k) }, h('i', { 'aria-hidden': 'true' }), period(k, data.today).title)));

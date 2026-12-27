import { h, num, day, panel, makeTable, choice, timeChart, profile, scale, spark, calendar, curve, scatter, planner, hideTip, resetCharts } from './charts.js';
import * as S from './stats.js';
import { SPORT, COLORS, clock, pace, hours, time, signed, parsePace, api, form, field, action, whenLoggedOut, tile, formText, acwrText, zoneBar } from './ui.js';
import { ziel, goalTeaser } from './goal.js';
import { einheit } from './session.js';
import { muster } from './patterns.js';
import { storyBar } from './story.js';

const root = document.getElementById('root');
const TABS = { heute: 'Heute', ziel: 'Ziel', belastung: 'Belastung', erholung: 'Erholung', muster: 'Muster', sport: 'Sportarten', einheiten: 'Einheiten', daten: 'Daten' };
const RANGES = [[30, '30 Tage'], [90, '90 Tage'], [180, '6 Monate'], [365, '1 Jahr']];
const MUSCLES = ['Beine', 'Rücken', 'Brust', 'Schultern', 'Arme', 'Rumpf', 'Sonstige'];
const store = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* privater Modus */ } } };
let span = +store.get('span') || 90, zoom = null, data, state, poll, focusRidge = false;
let plan = null, planKind = 'keep';

const route = () => { const [t, arg] = decodeURIComponent(location.hash.slice(1)).split('/'); return [TABS[t] || t === 'einheit' ? t : 'heute', arg]; };
const one = v => num(v, v % 1 ? 1 : 0);
const hrvName = () => data.hrv_kind === 'hrv_rmssd' ? 'HRV (rMSSD)' : 'HRV (SDNN)';

function login() {
  clearTimeout(poll); hideTip();
  root.replaceChildren(h('main', { class: 'login' }, h('div', {}, h('h1', {}, 'Sport-Monitor'),
    form([field('Passwort', 'password', { type: 'password', autocomplete: 'current-password', required: true, autofocus: true })], 'Anmelden', async v => { await api('login', { json: v }); await load(); }))));
}
async function load() {
  try { [data, state] = await Promise.all([api('dashboard'), api('state')]); render(); }
  catch (e) { if (!root.querySelector('.login')) root.replaceChildren(h('main', { class: 'login' }, h('div', {}, h('p', {}, e.message), action('Erneut laden', load, 'main')))); }
}

// ---------- Rahmen ----------
function range() {
  if (zoom) return zoom;
  const from = S.addDays(data.today, 1 - span), first = data.days[0].date;
  return [from < first ? first : from, data.today];
}
const zoomTo = (a, b) => { zoom = [a, b < data.today ? b : data.today]; render(true); };
function render(keep) {
  const y = scrollY; resetCharts(); clearTimeout(poll);
  const [want, arg] = route(), t = data.empty ? 'daten' : want;
  const views = { heute, belastung, erholung, sport, einheiten, daten, muster: () => muster(data), ziel: () => ziel(data, load), einheit: id => einheit(data, id) };
  const out = views[t](arg), nav = h('nav', { 'aria-label': 'Bereiche' }, Object.entries(TABS).map(([k, n]) => h('a', { href: '#' + k, 'aria-current': (k === t || (t === 'einheit' && k === 'einheiten')) && 'page', class: data.empty && k !== 'daten' && 'off' }, n)));
  const top = h('header', {}, h('h1', {}, 'Sport-Monitor'), nav, h('button', { class: 'quiet', async onclick() { await api('logout', { method: 'POST' }); login(); } }, 'Abmelden'));
  const notes = [state.demo && h('p', { class: 'note' }, 'Demo mit erfundenen Beispieldaten'), !state.demo && state.garmin.needs_login && h('p', { class: 'note' }, 'Garmin verlangt eine neue Anmeldung. Das geht im Bereich Daten.'), t !== 'daten' && loading()];
  const filter = ['belastung', 'erholung', 'sport', 'einheiten'].includes(t) && h('div', { class: 'filter' }, h('div', { class: 'choice', role: 'group', 'aria-label': 'Zeitraum' }, RANGES.map(([n, l]) => h('button', { 'aria-pressed': String(!zoom && n === span), onclick() { span = n; zoom = null; store.set('span', n); render(true); } }, l))),
    zoom ? h('button', { class: 'chip', onclick() { zoom = null; render(true); } }, `${day(zoom[0])} bis ${day(zoom[1], { year: 'numeric' })}`, h('span', { 'aria-hidden': 'true' }, ' ×'), h('span', { class: 'sr' }, ' Zoom aufheben')) : t !== 'einheiten' && h('p', { class: 'hint' }, 'Zum Zoomen einen Bereich im Diagramm aufziehen'));
  root.replaceChildren(
    h('div', { class: 'band' + (out.band ? ' tall' : '') }, h('div', { class: 'wrap' }, top, notes, out.band), out.ridge),
    h('main', { class: 'wrap' }, filter, out.body || out));
  if (intro) { intro = false; root.querySelector('.ridge')?.classList.add('first'); }
  const here = nav.querySelector('[aria-current]'); nav.scrollLeft = here.offsetLeft - nav.offsetLeft - 20;
  if (keep) scrollTo(0, y);
  if (focusRidge) { focusRidge = false; requestAnimationFrame(() => requestAnimationFrame(() => root.querySelector('.ridge svg')?.focus({ preventScroll: true }))); }
}

// Außerhalb von „Daten“ läuft nur die Zeile mit, damit kein Diagramm unter der Maus neu entsteht.
const progress = g => `${num(state.activities.garmin || 0)} Einheiten, Tageswerte ${g.backfill_until ? 'bis ' + day(g.backfill_until, { year: 'numeric' }) : 'folgen'}`;
function loading() {
  if (state.demo || !state.garmin.running) return null;
  const text = h('span', {}, `Garmin lädt noch: ${progress(state.garmin)}. `), at = setTimeout(tick, 10000);
  poll = at;
  async function tick() {
    try { state = await api('state'); } catch { return; }
    if (!text.isConnected) return;
    text.textContent = state.garmin.running ? `Garmin lädt noch: ${progress(state.garmin)}. ` : 'Der Abgleich mit Garmin ist beendet. ';
    if (state.garmin.running) poll = setTimeout(tick, 10000);
  }
  return h('p', { class: 'note' }, text, action('Anzeige aktualisieren', load));
}

const line = (name, color, key, days, extra) => ({ type: 'line', name, color, points: days.map(r => ({ d: r.date, v: r[key] })), ...extra });

// ---------- Heute ----------
function heute(arg) {
  const days = data.days, at = Math.max(0, days.findIndex(r => r.date === arg)), i = arg && days[at].date === arg ? at : days.length - 1, r = days[i];
  const today = r.date === data.today, a = data.advice[r.advice], before = days.slice(Math.max(0, i - 60), i);
  const go = (d, focus) => { focusRidge = !!focus; location.hash = d === data.today ? 'heute' : 'heute/' + d; };
  const acts = data.activities.filter(x => x.date === r.date), hist = k => before.map(x => x[k]).filter(v => v != null);
  const sleepHist = hist('sleep_h'), sm = S.mean(sleepHist), sd = sleepHist.length ? Math.sqrt(S.mean(sleepHist.map(v => (v - sm) ** 2))) : 0;
  const rh = hist('rhr'), rs = rh.length ? Math.sqrt(S.mean(rh.map(v => (v - r.rhr_base) ** 2))) : 0;

  // Übliche Last pro Stunde der Hauptsportart, damit die Zielspanne greifbar wird.
  let target = null;
  if (today && data.target) {
    const recent = data.activities.filter(x => x.date > S.addDays(data.today, -90)), main = ['ride', 'run'].sort((p, q) => recent.filter(x => x.sport === q).length - recent.filter(x => x.sport === p).length)[0];
    const rate = S.median(recent.filter(x => x.sport === main).map(x => x.load / x.duration * 3600)), [lo, hi] = data.target.map(v => Math.round(v / 5) * 5);
    target = h('p', { class: 'target' }, h('span', {}, 'Sinnvolle Last heute'), h('b', {}, hi < 10 ? 'Pause' : lo < 10 ? `bis ${hi}` : `${lo} bis ${hi}`), hi >= 10 && rate && h('span', {}, `Das sind ${lo < 10 ? 'höchstens' : clock(lo / rate * 3600) + ' bis'} ${clock(hi / rate * 3600)} ${main === 'ride' ? 'Rad' : 'Laufen'} in deinem üblichen Tempo.`));
  }
  const done = acts.length > 0 && h('ul', { class: 'done-list' }, acts.map(x => h('li', {}, h('i', { style: `background:${COLORS[x.sport]}` }), h('a', { href: '#einheit/' + x.id }, x.name || SPORT[x.sport][0]), h('b', {}, clock(x.duration)), h('span', {}, `Last ${num(x.load)}`))));
  const band = h('div', { class: 'hero' },
    h('div', {},
      h('div', { class: 'daynav' }, h('button', { 'aria-label': 'Tag davor', disabled: i === 0, onclick: () => go(days[i - 1].date) }, '‹'), h('h2', {}, today ? 'Heute, ' : '', day(r.date, { weekday: today ? undefined : 'long', month: 'long' })), h('button', { 'aria-label': 'Tag danach', disabled: today, onclick: () => go(days[i + 1].date) }, '›'), !today && h('button', { class: 'back', onclick: () => go(data.today) }, 'Zu heute')),
      h('div', { class: 'score' }, h('p', { class: 'num' }, num(r.score)), h('div', {}, h('p', { class: 'label' }, 'Recovery von 100'), h('p', { class: 'status' }, h('i', { class: r.advice }), a[0]), h('p', { class: 'why' }, a[1]))),
      target, done),
    h('div', { class: 'scales' }, h('p', { class: 'label' }, 'Gegen deine letzten 60 Tage', h('span', {}, 'rechts ist besser')),
      scale({ name: hrvName(), value: r.hrv, fmt: v => num(v) + ' ms', hist: hist('hrv'), low: r.hrv_low, high: r.hrv_high }),
      scale({ name: 'Ruhepuls', value: r.rhr, fmt: v => num(v) + ' bpm', hist: rh, low: r.rhr_base - rs / 2, high: r.rhr_base + rs / 2, lowBetter: true }),
      scale({ name: 'Schlaf', value: r.sleep_h, fmt: hours, hist: sleepHist, low: sm - sd / 2, high: sm + sd / 2 })));
  const [readout, ridge] = profile({ days: days.slice(-Math.min(365, days.length)), acts: data.activities, colors: COLORS, selected: r.date, pick: go });

  const wk = S.monday(r.date), week = S.sum(S.within(days, wk, r.date), 'load'), past = [1, 2, 3, 4].map(n => S.sum(S.within(days, S.addDays(wk, -7 * n), S.addDays(wk, 6 - 7 * n)), 'load')), usual = i >= 34 ? S.mean(past) : null;
  const last28 = days.slice(Math.max(0, i - 27), i + 1), month = days[i - 28], share = S.zoneShare(S.within(data.activities, S.addDays(r.date, -27), r.date));
  return { band, ridge: h('div', {}, h('div', { class: 'wrap' }, readout), ridge), body: [
    h('p', { class: 'hint center' }, 'Der Berg vorn ist deine Fitness. Was dahinter herausragt, ist Ermüdung. Ein Klick wählt den Tag.'),
    today && alertList(),
    today && storyBar(data),
    h('div', { class: 'tiles' },
      tile('Diese Woche', num(week), usual && `von üblich ${num(usual)}`, usual && `${num(week / usual * 100)} % deiner normalen Wochenlast`, usual && h('div', { class: 'meter' }, h('i', { style: `width:${Math.min(100, week / usual * 100)}%` }))),
      tile('Form', signed(r.form), null, formText(r.form), spark(last28.map(x => x.form))),
      tile('Fitness', num(r.ctl), null, month ? `${signed(r.ctl - month.ctl, 1)} in 28 Tagen` : 'Baut sich über 42 Tage auf', spark(last28.map(x => x.ctl))),
      tile('Akut zu chronisch', num(r.acwr, 2), null, acwrText(r.acwr), r.acwr != null && h('div', { class: 'zone' }, h('i', { style: `left:${Math.min(100, r.acwr / 2 * 100)}%` }))),
      tile('Schlafdefizit', hours(r.sleep_debt), null, 'Summe aus 14 Nächten', spark(last28.map(x => x.sleep_debt))),
      tile('Locker trainiert', share ? num(share[0] * 100) : '–', '%', share ? `Letzte 28 Tage, ${num(share[2] * 100)} % hart` : 'Pulszonen fehlen', share && zoneBar(share))),
    h('div', { class: 'grid' }, goalTeaser(data), habits(r.date)),
    data.insights.length > 0 && [h('h2', {}, 'Was deine Erholung bewegt'), insightGrid(2)],
  ] };
}
const LEVEL = { warn: 'Warnung', watch: 'Hinweis', good: 'Fortschritt' };
function alertList() {
  if (!data.alerts.length) return h('p', { class: 'calm' }, h('i', { class: 'mark good', 'aria-hidden': 'true' }), 'Keine Auffälligkeiten bei Erholung, Last und Effizienz.');
  return h('ul', { class: 'alerts' }, data.alerts.map(a => h('li', {}, h('i', { class: 'mark ' + a.level, 'aria-hidden': 'true' }), h('div', {}, h('h3', {}, h('span', { class: 'sr' }, LEVEL[a.level] + ': '), a.title), h('p', {}, a.text)), h('a', { href: '#' + a.tab }, 'Ansehen'))));
}
/** Haken für den gewählten Tag, daneben die 14 Tage davor. */
function habits(date) {
  const { names, log, effects } = data.habits;
  if (!names.length) return panel('Gewohnheiten', 'Hake täglich ab, was dir wichtig ist. Nach einigen Wochen siehst du, ob es sich in deiner HRV zeigt.', h('a', { href: '#daten' }, 'Gewohnheiten anlegen'));
  const span = Array.from({ length: 14 }, (_, i) => S.addDays(date, i - 14)), has = (d, n) => log[d]?.includes(n);
  const row = n => {
    const on = !!has(date, n), count = span.filter(d => has(d, n)).length, e = effects[n];
    return h('li', {}, h('button', { class: 'tickbox', role: 'checkbox', 'aria-checked': String(on), async onclick() {
      try { await api('habits/tick', { json: { date, habit: n, done: !on } }); } catch (x) { alert(x.message); return; }
      log[date] = on ? log[date].filter(x => x !== n) : [...(log[date] || []), n]; render(true);
    } }, h('i', { 'aria-hidden': 'true' }), n),
    h('span', { class: 'dots', title: `${count} von 14 Tagen` }, span.map(d => h('i', { class: has(d, n) ? 'on' : '' })), h('span', { class: 'sr' }, `${count} von 14 Tagen`)),
    e && h('p', { class: 'sub' }, `Am Morgen danach ist deine HRV ${num(Math.abs(e.diff), 1)} ms ${e.diff > 0 ? 'höher' : 'niedriger'} (${e.n} Tage).`));
  };
  return panel('Gewohnheiten', date === data.today ? 'Heute, daneben die 14 Tage davor' : `${day(date)}, daneben die 14 Tage davor`, h('ul', { class: 'habits' }, names.map(row)));
}
const FACTOR = {
  sleep: { x: 'Schlaf', get: (d, i) => d[i].sleep_h, fmt: v => num(v, 1) + ' h', high: s => `Nach Nächten ab ${hours(s)}` },
  bedtime: { x: 'Einschlafzeit', get: (d, i) => d[i].bedtime, fmt: time, high: s => `Wenn du nach ${time(s)} Uhr einschläfst` },
  load: { x: 'Last am Vortag', get: (d, i) => d[i - 1].load, fmt: v => num(v), high: s => `Nach Tagen mit Last ab ${num(s)}` },
};
function insightGrid(limit) {
  const d = data.days.slice(-181);
  const list = data.insights.slice().sort((a, b) => Math.abs(b.diff) / b.low - Math.abs(a.diff) / a.low).slice(0, limit);
  return h('div', { class: 'grid' + (list.length % 3 ? '' : ' three') }, list.map(x => {
    const f = FACTOR[x.factor], rhr = x.target === 'rhr', unit = rhr ? 'Schläge' : 'ms';
    const points = d.map((r, i) => i && { d: r.date, x: f.get(d, i), y: r[x.target] }).filter(p => p && p.x != null && p.y != null);
    return panel(`${f.high(x.split)} ist ${rhr ? 'dein Ruhepuls' : 'deine HRV'} ${num(Math.abs(x.diff), 1)} ${unit} ${x.diff > 0 ? 'höher' : 'niedriger'}`, `${x.n} Tage. Ein Zusammenhang, noch kein Beweis für eine Ursache.`,
      scatter({ points, split: x.split, low: x.low, high: x.high, fx: f.fmt, fy: v => num(v), xName: f.x, yName: rhr ? 'Ruhepuls' : 'HRV' }), { cls: 'insight' });
  }));
}

// ---------- Belastung ----------
let weekKey = 'load';
function weekChart(from, to, opt = {}) {
  const w = S.weeks(data.activities, from, to), key = opt.key || weekKey, only = opt.only;
  const keys = only || Object.keys(SPORT).filter(k => w.some(x => x.sports[k]?.[key]));
  return timeChart({ title: opt.title || 'Wochen im Vergleich', sub: opt.sub, from: S.monday(from), to: w.at(-1).date, unit: 7, fmt: key === 'load' ? undefined : one, wide: opt.wide, head: opt.head, height: opt.height,
    layers: keys.map(k => ({ type: 'bars', name: only ? 'Kilometer' : SPORT[k][0], color: COLORS[k], points: w.map(x => ({ d: x.date, v: x.sports[k]?.[key] || 0 })) })) });
}
function belastung() {
  const [from, to] = range(), d = data.days, onZoom = zoomTo;
  const holder = h('div', { class: 'wide slot' }), weeksUi = () => holder.replaceChildren(weekChart(from, to, { sub: weekKey === 'load' ? '100 entspricht einer Stunde an der Schwelle' : null, head: choice('Messgröße', [['load', 'Last'], ['hours', 'Stunden'], ['km', 'Kilometer']], weekKey, k => { weekKey = k; weeksUi(); }) }));
  weeksUi();
  const zones = S.weeks(data.activities, from, to), max = Math.max(1, ...d.map(r => r.load)), acts = new Map();
  for (const a of data.activities) acts.set(a.date, [...(acts.get(a.date) || []), a]);
  const share = S.zoneShare(S.within(data.activities, from, to));
  return [planUi(), h('div', { class: 'grid' },
    timeChart({ title: 'Fitness, Ermüdung und Form', sub: 'Form ist Fitness minus Ermüdung vom Vortag. Unter −30 wird es riskant.', from, to, onZoom, wide: true, height: 280, refs: [{ name: 'Grenze', value: -30 }],
      layers: [line('Fitness', 'var(--fit)', 'ctl', d, { fill: true }), line('Ermüdung', 'var(--fat)', 'atl', d), line('Form', 'var(--ink2)', 'form', d)] }),
    holder,
    yearUi(),
    panel('Dein Trainingsjahr', 'Jedes Feld ein Tag, je kräftiger, desto mehr Last. Ein Klick öffnet den Tag.', calendar({ days: d.slice(-371), level: r => r.load <= 0 ? 0 : Math.min(4, 1 + Math.floor(r.load / max * 1.6 * 4)), pick: x => { location.hash = 'heute/' + x; },
      describe: x => [...(acts.get(x) || []).map(a => ({ color: COLORS[a.sport], value: num(a.load), name: a.name || SPORT[a.sport][0] })), ...(acts.has(x) ? [] : [{ value: 'Ruhetag', name: '' }])] }), { wide: true }),
    timeChart({ title: 'Akut zu chronisch', sub: 'Last der letzten 7 Tage gegen den 28-Tage-Schnitt', from, to, onZoom, fmt: v => num(v, 2), refs: [{ name: 'niedrig', value: .8 }, { name: 'erhöht', value: 1.3 }], layers: [line('ACWR', 'var(--fit)', 'acwr', d)] }),
    timeChart({ title: 'Intensität pro Woche', sub: share ? `Im Zeitraum ${num(share[0] * 100)} % locker, ${num(share[1] * 100)} % mittel, ${num(share[2] * 100)} % hart` : 'Stunden in Pulszonen', from: S.monday(from), to: zones.at(-1).date, unit: 7, fmt: one, none: 'Noch keine Pulszonen im Zeitraum.',
      layers: ['Locker', 'Mittel', 'Hart'].map((name, i) => ({ type: 'bars', name, color: `var(--z${i + 1})`, points: zones.map(w => ({ d: w.date, v: w.zones[i] })) })) }),
    timeChart({ title: 'Monotonie', sub: 'Über 2 fehlt der Wechsel zwischen hart und locker', from, to, onZoom, height: 150, fmt: v => num(v, 1), refs: [{ name: 'Grenze', value: 2 }], layers: [line('Monotonie', 'var(--fit)', 'monotony', d)] }),
    timeChart({ title: 'Strain', sub: 'Wochenlast mal Monotonie', from, to, onZoom, height: 150, zero: true, layers: [line('Strain', 'var(--fit)', 'strain', d, { fill: true })] }))];
}
let yearKey = 'hours', yearSport = 'all';
function yearUi() {
  const y = +data.today.slice(0, 4), start = S.num(`${y}-01-01`), upto = S.num(data.today) - start, holder = h('div', { class: 'wide slot' });
  const used = Object.keys(SPORT).filter(k => data.years.some(a => a[1] === k)), pick = { hours: a => a[2] / 3600, km: a => a[3] / 1000, up: a => a[4] };
  const paint = () => {
    const acts = data.years.filter(a => yearSport === 'all' || a[1] === yearSport);
    const run = (year, end) => { const s0 = S.num(`${year}-01-01`), sums = new Array(end + 1).fill(0); for (const a of acts) { const i = S.num(a[0]) - s0; if (i >= 0 && i <= end) sums[i] += pick[yearKey](a); } let t = 0; return sums.map((v, i) => ({ d: S.iso(start + i), v: t += v })); };
    const now = run(y, upto), old = run(y - 1, 364), v = now.at(-1).v, w = old[Math.min(364, upto)].v, unit = { hours: 'Stunden', km: 'Kilometer', up: 'Höhenmeter' }[yearKey], first = data.years[0]?.[0];
    const sub = first > `${y - 1}-01-31` ? `Für ${y - 1} liegen Daten erst ab ${day(first)} vor.` : `${num(v)} ${unit}, ${num(Math.abs(v - w))} ${v >= w ? 'mehr' : 'weniger'} als am gleichen Tag ${y - 1}`;
    holder.replaceChildren(timeChart({ title: `${y} gegen ${y - 1}`, sub, from: S.iso(start), to: `${y}-12-31`, at: data.today, height: 240, zero: true, layers: [{ type: 'line', name: String(y - 1), color: 'var(--rest)', points: old }, { type: 'line', name: String(y), color: 'var(--fit)', fill: true, points: now }],
      head: [choice('Sportart', [['all', 'Alle'], ...used.filter(k => k !== 'other').map(k => [k, SPORT[k][0]])], yearSport, k => { yearSport = k; paint(); }), choice('Messgröße', [['hours', 'Stunden'], ['km', 'km'], ['up', 'Hm']], yearKey, k => { yearKey = k; paint(); })] }));
  };
  paint(); return holder;
}
function planUi() {
  const days = data.days, kinds = [['keep', 'Weiter so'], ['build', 'Aufbau'], ['easy', 'Entlastung'], ['taper', 'Wettkampf'], ['rest', 'Pause']];
  if (!plan || plan.day !== data.today) plan = Object.assign(S.presetPlan(days, planKind), { day: data.today });
  const out = h('div', { class: 'tiles four' }), sim = p => S.forecast(days, p), now = days.at(-1);
  const tell = p => {
    const f = sim(p), end = f.at(-1), best = f.reduce((m, r) => r.form > m.form ? r : m), hard = f.reduce((m, r) => (r.acwr || 0) > (m.acwr || 0) ? r : m);
    out.replaceChildren(tile('Fitness in 14 Tagen', num(end.ctl), null, `${signed(end.ctl - now.ctl, 1)} gegenüber heute`), tile(`Form am ${day(end.date)}`, signed(end.form), null, formText(end.form)),
      tile('Frischester Tag', day(best.date, { weekday: 'short' }), null, `Form ${signed(best.form)}`), tile('Höchstes ACWR', num(hard.acwr, 2), null, hard.acwr == null ? acwrText(null) : `${acwrText(hard.acwr)} am ${day(hard.date)}`));
  };
  const chart = planner({ days, plan, simulate: sim, change: p => { for (const b of pick.children) b.setAttribute('aria-pressed', 'false'); tell(p); } });
  const pick = choice('Vorlage', kinds, planKind, k => { planKind = k; plan = Object.assign(S.presetPlan(days, k), { day: data.today }); render(true); });
  tell(plan);
  return panel('Formplaner', 'Was passiert mit deiner Form, wenn du die nächsten 14 Tage so trainierst?', h('div', {}, h('div', { class: 'readout' }, h('span', {}, h('i', { style: 'background:var(--fit)' }), 'Fitness'), h('span', {}, h('i', { style: 'background:var(--fat)' }), 'Ermüdung'), h('span', {}, h('i', { class: 'box', style: 'background:var(--plan)' }), 'Geplante Last')), chart, out),
    { head: pick, cls: 'plan', table: () => ({ head: ['Tag', 'Last', 'Fitness', 'Ermüdung', 'Form', 'ACWR'], rows: sim(plan).map(r => [day(r.date, { weekday: 'short' }), num(r.load), num(r.ctl), num(r.atl), signed(r.form), num(r.acwr, 2)]) }) });
}

// ---------- Erholung ----------
function erholung() {
  const [from, to] = range(), d = data.days, inside = S.within(d, from, to), onZoom = zoomTo, has = k => inside.some(r => r[k] != null);
  const base = { from, to, onZoom }, faint = (name, k) => ({ type: 'faint', name, color: 'var(--fit)', points: d.map(r => ({ d: r.date, v: r[k] })) });
  const avg = k => ({ type: 'line', name: '7-Tage-Schnitt', color: 'var(--fit)', points: S.smooth(d, k) });
  const small = (title, sub, k, opt = {}) => has(k) && timeChart({ ...base, title, sub, height: 130, ...opt, layers: opt.sparse ? [{ type: 'line', name: 'Messwert', color: 'var(--fit)', join: 31, points: d.map(r => ({ d: r.date, v: r[k] })) }] : [faint('Tag', k), avg(k)] });
  const nights = d.filter(r => r.bedtime != null && r.sleep_h != null).map(r => ({ d: r.date, lo: r.bedtime, hi: r.bedtime + r.sleep_h + (r.sleep_awake_h || 0) }));
  const beds = S.within(d, S.addDays(to, -13), to).map(r => r.bedtime).filter(v => v != null), bm = S.mean(beds), jitter = beds.length >= 5 ? Math.sqrt(S.mean(beds.map(v => (v - bm) ** 2))) * 60 : null;
  const stage = (name, k, color) => ({ type: 'bars', name, color, points: d.map(r => ({ d: r.date, v: r[k] || 0 })) }), staged = inside.some(r => r.sleep_deep_h), cur = inside.map(r => r.score), prev = S.within(d, S.addDays(from, -inside.length), S.addDays(from, -1)).map(r => r.score);
  const good = inside.filter(r => r.score >= 60).length, scored = cur.filter(v => v != null).length, need = data.sleep_need, trend = S.mean(prev) == null || S.mean(cur) == null ? null : S.mean(cur) - S.mean(prev);
  return [h('div', { class: 'tiles four' },
    tile('Recovery im Schnitt', num(S.mean(cur)), null, trend == null ? 'Kein Vergleichszeitraum' : `${signed(trend, 1)} zum Zeitraum davor`), tile('Erholte Tage', scored ? num(good / scored * 100) : '–', '%', `${good} von ${scored} Tagen ab 60`),
    tile('Schlaf im Schnitt', hours(S.mean(inside.map(r => r.sleep_h))), null, `Bedarf ${hours(need)}`), tile('Einschlafzeit schwankt', num(jitter), 'min', bm == null ? null : `Im Schnitt ${time(bm)} Uhr, 14 Nächte`)),
  h('div', { class: 'grid' },
    timeChart({ ...base, title: 'Recovery', sub: 'HRV 40 %, Schlaf 35 %, Ruhepuls 25 %, gemessen an deinem Normalbereich', wide: true, height: 220, zero: true, layers: [faint('Tag', 'score'), avg('score')] }),
    timeChart({ ...base, title: hrvName(), sub: 'In ms, gegen deinen Normalbereich', layers: [{ type: 'band', name: 'Normalbereich', color: 'var(--fit)', points: d.map(r => ({ d: r.date, lo: r.hrv_low, hi: r.hrv_high })) }, faint('Nacht', 'hrv'), { type: 'line', name: '7-Tage-Schnitt', color: 'var(--fit)', points: d.map(r => ({ d: r.date, v: r.hrv7 })) }] }),
    timeChart({ ...base, title: 'Ruhepuls', sub: 'In Schlägen pro Minute', layers: [line('60-Tage-Basis', 'var(--rest)', 'rhr_base', d), faint('Tag', 'rhr'), avg('rhr')] }),
    timeChart({ ...base, title: 'Schlaffenster', sub: 'Vom Einschlafen bis zum Aufwachen. Je bündiger die Kanten, desto regelmäßiger dein Rhythmus.', flip: true, wide: true, height: 240, fmt: time, none: 'Keine Einschlafzeiten im Zeitraum.', layers: [{ type: 'range', name: 'Schlaf', color: 'var(--fit)', points: nights }] }),
    timeChart({ ...base, title: 'Schlafphasen', sub: 'In Stunden pro Nacht', wide: true, fmt: one, refs: [{ name: 'Bedarf', value: need }], layers: staged ? [stage('Tief', 'sleep_deep_h', 'var(--z3)'), stage('REM', 'sleep_rem_h', 'var(--z2)'), stage('Leicht', 'sleep_light_h', 'var(--z1)')] : [stage('Schlaf', 'sleep_h', 'var(--z2)')] })),
  data.insights.length > 0 && [h('h2', {}, 'Was deine Erholung bewegt'), insightGrid(6)],
  h('h2', {}, 'Weitere Werte'),
  h('div', { class: 'grid three' },
    timeChart({ ...base, title: 'Schlafdefizit', sub: 'Fehlende Stunden aus 14 Nächten', height: 130, zero: true, fmt: one, layers: [line('Defizit', 'var(--fit)', 'sleep_debt', d, { fill: true })] }),
    small('Trainingsbereitschaft', 'Garmin, am Morgen', 'readiness'), small('Schlafscore', 'Garmin', 'sleep_score'), small('Stress', 'Garmin, Tagesmittel', 'stress'), small('Body Battery', 'Garmin, Höchstwert', 'body_battery'),
    small('Atemfrequenz', 'Atemzüge pro Minute', 'respiration', { fmt: v => num(v, 1) }), small('Sauerstoffsättigung', 'In Prozent', 'spo2', { fmt: v => num(v, 1) }), small('Gewicht', 'In kg', 'weight', { fmt: v => num(v, 1), sparse: true }), small('Körperfett', 'In Prozent', 'body_fat', { fmt: v => num(v, 1), sparse: true }), small('Schritte', 'Pro Tag', 'steps', { zero: true }))];
}

// ---------- Sportarten ----------
let curveUnit = 'w';
function sport(arg) {
  const [from, to] = range(), len = S.num(to) - S.num(from) + 1, inside = S.within(data.activities, from, to), before = S.within(data.activities, S.addDays(from, -len), S.addDays(from, -1));
  const used = Object.keys(SPORT).filter(k => k !== 'other' && data.activities.some(a => a.sport === k));
  if (!used.length) return h('p', { class: 'empty' }, 'Noch keine Einheiten.');
  const key = used.includes(arg) ? arg : used[0], list = inside.filter(a => a.sport === key), old = before.filter(a => a.sport === key), th = data.thresholds;
  const tabs = h('div', { class: 'sports', role: 'group', 'aria-label': 'Sportart' }, used.map(k => h('a', { href: '#sport/' + k, 'aria-current': k === key && 'true' }, h('i', { style: `background:${COLORS[k]}` }), SPORT[k][2])));
  if (!list.length) return [tabs, h('p', { class: 'empty' }, `Keine Einheiten in diesem Zeitraum. ${SPORT[key][2]} gab es zuletzt am ${day(data.activities.findLast(a => a.sport === key).date)}.`)];
  const base = { from, to, onZoom: zoomTo }, color = COLORS[key], full = data.days[0].date <= S.addDays(from, -len);
  const dots = (title, sub, k, opt = {}) => timeChart({ ...base, title, sub, ...opt, layers: [{ type: 'dots', name: 'Einheit', color, points: list.filter(a => a[k] != null).map(a => ({ d: a.date, v: a[k] })) }] });
  const vo2 = k => timeChart({ ...base, title: 'VO₂max', sub: 'In ml pro kg und Minute', fmt: v => num(v, 1), layers: [{ type: 'line', name: 'VO₂max', color, join: 60, points: data.days.map(r => ({ d: r.date, v: r[k] })) }] });
  const change = (k, unit, scale = 1, digits = 0) => full && old.length ? `${signed((S.sum(list, k) - S.sum(old, k)) / scale, digits)} ${unit} zum Zeitraum davor` : `${list.length} Einheiten`;
  const gain = k => { const p = S.mean(list.map(a => a[k])), q = S.mean(old.map(a => a[k])); return p && q && full ? (p / q - 1) * 100 : null; };
  const lastOf = k => data.days.findLast(r => r[k] != null)?.[k], w = lastOf('weight'), estimated = k => th.estimated.includes(k) ? 'Geschätzt' : 'Eingestellt', missing = 'Im Bereich Daten eintragen';
  const kmWeeks = (sub, opt) => weekChart(from, to, { key: 'km', only: [key], title: 'Kilometer pro Woche', sub, ...opt });
  const longest = k => list.reduce((m, a) => (a[k] || 0) > (m[k] || 0) ? a : m);
  if (key === 'ride') {
    const recent = S.bestCurve(data.activities.filter(a => a.sport === 'ride' && a.date > S.addDays(data.today, -90))), e = recent[1200] && recent[1200].w * .95, holder = h('div');
    const paint = () => { const kg = curveUnit === 'kg', get = l => Object.fromEntries(Object.entries(S.bestCurve(l)).map(([k, v]) => [k, { v: kg ? v.w / w : v.w, date: v.date }])), now = get(list), past = get(old), any = Object.keys(now).length;
      holder.replaceChildren(any ? h('div', {}, h('div', { class: 'readout' }, h('span', {}, h('i', { style: `background:${color}` }), 'Dieser Zeitraum'), Object.keys(past).length > 0 && h('span', {}, h('i', { style: 'background:var(--rest)' }), 'Davor')), curve({ fmt: v => num(v, kg ? 1 : 0), series: [{ name: 'Dieser Zeitraum', color, data: now, main: true }, ...(Object.keys(past).length ? [{ name: 'Davor', color: 'var(--rest)', data: past }] : [])] })) : h('p', { class: 'empty' }, 'Keine Leistungsdaten in diesem Zeitraum.')); };
    paint(); const g = gain('ef');
    return [tabs, h('div', { class: 'tiles' }, tile('FTP', num(th.ftp), 'W', th.ftp ? estimated('ftp') : missing), tile('Leistungsgewicht', th.ftp && w ? num(th.ftp / w, 2) : '–', 'W/kg', w ? `Bei ${num(w, 1)} kg` : 'Gewicht fehlt'), tile('FTP aus Bestwerten', num(e), 'W', e && th.ftp ? `${signed(e - th.ftp)} W zur eingestellten` : '95 % der besten 20 Minuten'),
      tile('Effizienz', signed(g, 1), '%', g == null ? 'Kein Vergleichszeitraum' : 'Watt je Herzschlag, zum Zeitraum davor'), tile('Distanz', num(S.sum(list, 'distance') / 1000), 'km', change('distance', 'km', 1000)), tile('Längste Fahrt', num(longest('distance').distance / 1000), 'km', `${day(longest('distance').date)}, ${clock(longest('distance').duration)}`)),
    h('div', { class: 'grid' }, panel('Leistungskurve', 'Deine beste Durchschnittsleistung je Dauer', holder, { wide: true, head: w && choice('Einheit', [['w', 'Watt'], ['kg', 'W/kg']], curveUnit, k => { curveUnit = k; paint(); }), table: () => { const p = S.bestCurve(list), q = S.bestCurve(old); return { head: ['Sekunden', 'Dieser Zeitraum', 'Am', 'Davor'], rows: Object.keys(p).map(k => [k, num(p[k].w) + ' W', day(p[k].date), q[k] ? num(q[k].w) + ' W' : '–']) }; } }),
      dots('Effizienz', 'Watt pro Herzschlag, höher ist besser', 'ef', { fmt: v => num(v, 2) }), dots('Aerobe Entkopplung', 'In Prozent. Unter 5 gilt deine Grundlage als stabil.', 'decoupling', { fmt: v => num(v, 1), refs: [{ name: 'Ziel', value: 5 }] }), kmWeeks(`${num(S.sum(list, 'elevation'))} Höhenmeter im Zeitraum`), vo2('vo2max_ride'))];
  }
  if (key === 'run') {
    const g = gain('ef');
    return [tabs, h('div', { class: 'tiles' }, tile('Schwellenpace', pace(th.run_pace), '/km', th.run_pace ? 'Eingestellt' : missing), tile('Schwellenpuls', num(th.lthr), 'bpm', th.lthr ? estimated('lthr') : missing), tile('VO₂max', num(lastOf('vo2max_run'), 1), null, 'Letzter Messwert'),
      tile('Effizienz', signed(g, 1), '%', g == null ? 'Kein Vergleichszeitraum' : 'Meter je Herzschlag, zum Zeitraum davor'), tile('Distanz', num(S.sum(list, 'distance') / 1000), 'km', change('distance', 'km', 1000)), tile('Längster Lauf', num(longest('distance').distance / 1000, 1), 'km', `${day(longest('distance').date)}, ${clock(longest('distance').duration)}`)),
    th.run_pace && panel('Mögliche Zielzeiten', 'Hochgerechnet aus deiner Schwellenpace. Der Marathon setzt passende lange Läufe voraus.', h('div', { class: 'races' }, [['5 km', 5], ['10 km', 10], ['Halbmarathon', 21.0975], ['Marathon', 42.195]].map(([n, km]) => { const t = S.raceTime(th.run_pace, km); return h('div', {}, h('p', { class: 'label' }, n), h('p', { class: 'v' }, pace(t)), h('p', { class: 'sub' }, `${pace(t / km)} /km`)); }))),
    h('div', { class: 'grid' }, dots('Pace', 'Minuten pro km, oben ist schneller', 'pace', { fmt: pace, flip: true }), kmWeeks(), dots('Effizienz', 'Meter pro Herzschlag, höher ist besser', 'ef', { fmt: v => num(v, 2) }), dots('Aerobe Entkopplung', 'In Prozent. Unter 5 gilt deine Grundlage als stabil.', 'decoupling', { fmt: v => num(v, 1), refs: [{ name: 'Ziel', value: 5 }] }), dots('Schrittfrequenz', 'Schritte pro Minute', 'cadence'), vo2('vo2max_run'))];
  }
  if (key === 'swim') {
    const p = S.mean(list.map(a => a.pace)), q = S.mean(old.map(a => a.pace));
    return [tabs, h('div', { class: 'tiles four' }, tile('Schwellentempo (CSS)', pace(th.swim_css), '/100 m', th.swim_css ? 'Eingestellt' : missing), tile('Pace im Schnitt', pace(p), '/100 m', p && q && full ? `${num(Math.abs(p - q), 1)} s ${p < q ? 'schneller' : 'langsamer'} als davor` : 'Im Zeitraum'), tile('Distanz', num(S.sum(list, 'distance') / 1000, 1), 'km', change('distance', 'km', 1000, 1)), tile('Einheiten', num(list.length), null, clock(S.sum(list, 'duration')))),
      h('div', { class: 'grid' }, dots('Pace', 'Minuten pro 100 m, oben ist schneller', 'pace', { fmt: pace, flip: true }), dots('SWOLF', 'Züge plus Sekunden pro Bahn, niedriger ist besser', 'swolf', { fmt: v => num(v, 1) }), kmWeeks(null, { wide: true }))];
  }
  const wks = S.weeks(list, from, to), lifts = {}, none = 'Keine Satzdaten. Die liefert nur Garmin.';
  for (const a of list) for (const l of a.lifts || []) if (l.e1rm) (lifts[l.name] ??= []).push({ d: a.date, v: l.e1rm });
  const top = Object.entries(lifts).sort((a, b) => b[1].length - a[1].length).slice(0, 6), sets = wks.reduce((a, x) => a + Object.values(x.muscles).reduce((p, q) => p + q, 0), 0);
  // Je drei Einheiten am Anfang und Ende, damit ein einzelner Tag nicht entscheidet.
  const best = p => S.mean(p.map(x => x.v)), rise = top.filter(([, p]) => p.length >= 6).map(([n, p]) => [n, (best(p.slice(-3)) / best(p.slice(0, 3)) - 1) * 100]).sort((a, b) => b[1] - a[1])[0];
  return [tabs, h('div', { class: 'tiles four' }, tile('Einheiten', num(list.length), null, clock(S.sum(list, 'duration'))), tile('Volumen', num(S.sum(wks, 'volume') / 1000, 1), 't', 'Gewicht mal Wiederholungen'), tile('Sätze pro Woche', num(sets / wks.length, 1), null, `${num(sets)} insgesamt`), tile('Stärkste Entwicklung', rise ? signed(rise[1], 1) : '–', '%', rise ? `${rise[0]}, geschätztes 1RM`   : top.length ? 'Ab 6 Einheiten je Übung' : none)),
    h('div', { class: 'grid' }, timeChart({ title: 'Sätze pro Muskelgruppe', sub: 'Pro Woche', from: S.monday(from), to: wks.at(-1).date, unit: 7, none, layers: MUSCLES.filter(m => wks.some(x => x.muscles[m])).map(m => ({ type: 'bars', name: m, color: `var(--s${MUSCLES.indexOf(m) + 1})`, points: wks.map(x => ({ d: x.date, v: x.muscles[m] || 0 })) })) }),
      timeChart({ title: 'Volumen', sub: 'In kg pro Woche', from: S.monday(from), to: wks.at(-1).date, unit: 7, none, layers: [{ type: 'bars', name: 'Volumen', color, points: wks.map(x => ({ d: x.date, v: x.volume })) }] })),
    top.length > 0 && [h('h2', {}, 'Geschätzte Maximalkraft'), h('div', { class: 'grid three' }, top.map(([n, points]) => timeChart({ ...base, title: n, sub: '1RM in kg', height: 140, fmt: v => num(v, 1), layers: [{ type: 'line', name: '1RM', color, join: 999, points }] })))]];
}

// ---------- Einheiten ----------
let sortKey = 'date', only = null;
function einheiten() {
  const [from, to] = range(), all = S.within(data.activities, from, to), used = Object.keys(SPORT).filter(k => all.some(a => a.sport === k));
  if (!all.length) return h('p', { class: 'empty' }, 'Keine Einheiten in diesem Zeitraum.');
  if (only && !used.includes(only)) only = null;
  const body = h('div', { class: 'acts' }), rate = a => a.sport === 'ride' ? (a.np || a.avg_power ? `${num(a.np || a.avg_power)} W` : a.pace ? `${num(3600 / a.pace, 1)} km/h` : '–') : a.pace && ['run', 'swim'].includes(a.sport) ? `${pace(a.pace)} ${a.sport === 'swim' ? '/100 m' : '/km'}` : '–';
  const max = Math.max(...all.map(a => a.load));
  const row = a => {
    const facts = [['Beginn', a.start.slice(11, 16) + ' Uhr'], ['Puls', a.avg_hr && `${num(a.avg_hr)} im Schnitt, ${num(a.max_hr)} maximal`], ['Höhenmeter', a.elevation && num(a.elevation)], ['Trittfrequenz', a.sport === 'ride' && a.cadence && num(a.cadence)], ['Schrittfrequenz', a.sport === 'run' && a.cadence && num(a.cadence)], ['Entkopplung', a.decoupling != null && num(a.decoupling, 1) + ' %'], ['SWOLF', a.swolf && num(a.swolf, 1)], ['Kalorien', a.calories && num(a.calories)], ['Last berechnet aus', a.method], ['Quelle', a.source === 'garmin' ? 'Garmin' : 'Apple Health']].filter(f => f[1]);
    const share = S.three(a.zones);
    return h('details', {}, h('summary', {}, h('i', { class: 'dot', style: `background:${COLORS[a.sport]}` }), h('span', { class: 'who' }, h('b', {}, a.name || SPORT[a.sport][0]), h('span', {}, `${day(a.date, { weekday: 'short' })}, ${SPORT[a.sport][0]}`)), h('span', {}, clock(a.duration)), h('span', { class: 'opt' }, a.distance ? num(a.distance / 1000, 1) + ' km' : '–'), h('span', { class: 'opt' }, rate(a)), h('span', { class: 'loadbar' }, h('i', { style: `transform:scaleX(${a.load / max})` }), h('b', {}, num(a.load)))),
      h('div', { class: 'more' }, share && h('div', {}, zoneBar(share), h('p', { class: 'sub' }, `${num(share[0] * 100)} % locker, ${num(share[1] * 100)} % mittel, ${num(share[2] * 100)} % hart`)),
        h('dl', {}, facts.map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v)))), a.lifts?.length > 0 && h('div', { class: 'scroll' }, makeTable({ head: ['Übung', 'Sätze', 'Wdh.', 'Volumen', '1RM'], rows: a.lifts.map(l => [l.name, num(l.sets), num(l.reps), num(l.volume) + ' kg', l.e1rm ? num(l.e1rm, 1) + ' kg' : '–']) })), h('p', { class: 'links' }, h('a', { href: '#einheit/' + a.id }, 'Einheit auswerten'), h('a', { href: '#heute/' + a.date }, 'Diesen Tag ansehen'))));
  };
  const paint = () => { const l = all.filter(a => !only || a.sport === only).sort((a, b) => sortKey === 'date' ? b.start.localeCompare(a.start) : (b[sortKey] || 0) - (a[sortKey] || 0));
    body.replaceChildren(h('p', { class: 'sub' }, `${l.length} Einheiten, ${clock(S.sum(l, 'duration'))}, Last ${num(S.sum(l, 'load'))}`), ...l.map(row)); };
  paint();
  return [h('div', { class: 'filter' }, choice('Sportart', [[null, 'Alle'], ...used.map(k => [k, SPORT[k][0]])], only, k => { only = k; paint(); }), choice('Sortierung', [['date', 'Neueste'], ['load', 'Härteste'], ['duration', 'Längste']], sortKey, k => { sortKey = k; paint(); })), body];
}

// ---------- Daten ----------
function daten() {
  const g = state.garmin, a = state.apple, imp = a.import, off = state.demo;
  if (g.running || imp.running) poll = setTimeout(async () => {
    if (route()[0] !== 'daten' && !data.empty) return;
    // Wer gerade tippt, soll sein Formular nicht verlieren.
    if (document.activeElement?.tagName === 'INPUT') { poll = setTimeout(load, 5000); return; }
    await load();
  }, 5000);
  const stamp = t => t ? new Date(t).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' }) : 'noch nie', lead = t => h('p', { class: 'lead' }, t);
  const loginForm = () => g.mfa_pending
    ? form([field('Code von Garmin (E-Mail, SMS oder App)', 'code', { inputmode: 'numeric', autocomplete: 'one-time-code', required: true })], 'Code bestätigen', async v => { await api('garmin/mfa', { json: v }); await load(); })
    : form([field('E-Mail bei Garmin', 'email', { type: 'email', autocomplete: 'off', required: true }), field('Passwort bei Garmin', 'password', { type: 'password', autocomplete: 'off', required: true })], 'Garmin verbinden', async v => { await api('garmin/connect', { json: v }); await load(); });
  const counts = k => `${num(state.activities[k] || 0)} Einheiten, ${num(state.nights[k] || 0)} Nächte.`;
  const garminCard = panel('Garmin Connect', null, h('div', {}, off ? h('p', { class: 'sub' }, 'In der Demo abgeschaltet.') : [
    g.connected && [h('p', {}, g.running ? 'Abgleich läuft …' : `Letzter Abgleich: ${stamp(g.last_sync)}`), h('p', { class: 'sub' }, counts('garmin') + (g.backfill_until && g.backfill_until > g.backfill_goal ? ` Tageswerte geladen bis ${day(g.backfill_until, { year: 'numeric' })}, Ziel ${day(g.backfill_goal, { year: 'numeric' })}.` : '')), g.skipped.length > 0 && h('p', { class: 'sub' }, 'Nicht abrufbar: ' + g.skipped.join(', '))],
    g.error && h('p', { class: 'err' }, g.error),
    (!g.connected || g.needs_login) && [h('p', { class: 'sub' }, 'Dein Passwort wird nur für diese Anmeldung benutzt und nicht gespeichert. Der Zugang läuft über eine inoffizielle Schnittstelle, die Garmin jederzeit ändern kann.'), loginForm()],
    g.connected && h('div', { class: 'row' }, !g.needs_login && action('Jetzt abgleichen', async () => { await api('garmin/sync', { method: 'POST' }); setTimeout(load, 600); }), action('Trennen', async () => { if (confirm('Garmin trennen? Bereits geladene Daten bleiben erhalten.')) { await api('garmin/disconnect', { method: 'POST' }); await load(); } }))]));
  const file = h('input', { type: 'file', accept: '.zip,.xml', 'aria-label': 'Exportdatei auswählen' });
  const appleCard = panel('Apple Health', null, h('div', {}, off ? h('p', { class: 'sub' }, 'In der Demo abgeschaltet.') : [
    h('p', { class: 'sub' }, `${counts('apple')} Letzter Push: ${stamp(a.last_push)}`), lead('Historie einmalig einlesen'), h('p', { class: 'sub' }, 'Am iPhone: Health, Profilbild, "Alle Gesundheitsdaten exportieren". Dann die ZIP-Datei hier hochladen.'),
    imp.running ? h('p', {}, 'Import läuft …') : h('div', { class: 'row' }, file, action('Hochladen', async () => { if (!file.files[0]) throw new Error('Bitte zuerst eine Datei auswählen.'); await api('apple/export', { method: 'PUT', body: file.files[0] }); await load(); }, 'main')),
    imp.error && h('p', { class: 'err' }, imp.error), imp.result && h('p', {}, `Eingelesen: ${num(imp.result.days)} Tage und ${num(imp.result.workouts)} Einheiten.`),
    lead('Laufend übertragen'), h('p', { class: 'sub' }, 'Mit der iPhone-App Health Auto Export: Automation vom Typ REST API anlegen, Format JSON, Workouts in Version 2.'), h('p', { class: 'label' }, 'URL'), h('code', {}, location.origin + '/api/ingest/apple'), h('p', { class: 'label' }, 'Header "Authorization"'), h('code', {}, 'Bearer ' + a.token),
    action('Neuen Token erzeugen', async () => { if (confirm('Der alte Token funktioniert danach nicht mehr. Fortfahren?')) { await api('apple/token', { method: 'POST' }); await load(); } })]));
  const thForm = form([h('div', { class: 'fields' }, field('Gültig ab', 'valid_from', { type: 'date', required: true, value: data.today }), field('FTP (W)', 'ftp', { type: 'number' }), field('Schwellenpuls', 'lthr', { type: 'number' }), field('Maximalpuls', 'max_hr', { type: 'number' }), field('Schwellenpace /km', 'run_pace', { placeholder: '4:30' }), field('CSS /100 m', 'swim_css', { placeholder: '1:45' }))], 'Speichern', async v => {
    const body = { valid_from: v.valid_from };
    for (const k of ['ftp', 'lthr', 'max_hr']) if (v[k]) body[k] = +v[k];
    for (const k of ['run_pace', 'swim_css']) if (v[k].trim()) { body[k] = parsePace(v[k]); if (!body[k]) throw new Error('Pace bitte als Minuten:Sekunden eintragen, zum Beispiel 4:30.'); }
    await api('thresholds', { json: body }); await load();
  });
  const thCard = panel('Schwellenwerte', 'Grundlage der Trainingslast. Jeder Eintrag gilt ab seinem Datum, der erste auch für alle Einheiten davor.', h('div', {},
    state.thresholds.length > 0 && h('div', { class: 'scroll' }, makeTable({ head: ['Gültig ab', 'FTP', 'Schwellenpuls', 'Maximalpuls', 'Pace /km', 'CSS /100 m', 'Herkunft', ''], rows: state.thresholds.map(t => [day(t.valid_from, { year: 'numeric' }), num(t.ftp), num(t.lthr), num(t.max_hr), pace(t.run_pace), pace(t.swim_css), t.origin, off ? '' : action('Löschen', async () => { await api('thresholds/' + t.valid_from, { method: 'DELETE' }); await load(); })]) })), !off && thForm), { wide: true });
  const sleepCard = panel('Schlafbedarf', 'Maßstab für Schlafdefizit und Recovery', off ? h('p', {}, hours(state.sleep_need)) : form([field('Stunden pro Nacht', 'hours', { type: 'number', step: '0.25', min: 5, max: 11, value: state.sleep_need, required: true })], 'Speichern', async v => { await api('sleep-need', { json: { hours: +v.hours } }); await load(); }));
  const names = data.empty ? [] : data.habits.names;
  const habitCard = !data.empty && panel('Gewohnheiten', 'Bis zu sechs, die du täglich auf der Startseite abhakst. Umbenennen beginnt eine neue Zählung.', form([h('div', { class: 'fields' }, Array.from({ length: 6 }, (_, i) => field(`Nummer ${i + 1}`, 'n' + i, { maxlength: 40, value: names[i] || '' })))], 'Speichern', async v => {
    await api('habits', { json: { names: Object.values(v).map(x => x.trim()).filter(Boolean) } }); await load();
  }));
  return [data.empty && h('p', { class: 'empty' }, 'Verbinde zuerst eine Datenquelle. Danach füllen sich die anderen Bereiche von selbst.'), h('div', { class: 'grid' }, garminCard, appleCard, thCard, sleepCard, habitCard)];
}

let shown = route()[0], intro = true;
addEventListener('hashchange', () => { if (!data) return; const t = route()[0], same = t === shown && t !== 'einheit'; shown = t; const go = () => { render(same); if (!same) scrollTo(0, 0); };
  // Weiche Überblendung zwischen Bereichen, wo der Browser sie kann.
  if (!same && document.startViewTransition && !matchMedia('(prefers-reduced-motion:reduce)').matches) document.startViewTransition(go); else go(); });
whenLoggedOut(login);
load();

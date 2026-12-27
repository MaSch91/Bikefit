import { h, num, day, card, chart, segments, makeTable, hideTip } from './charts.js';

const root = document.getElementById('root');
const SPORT = {
  ride: ['Rad', 'var(--s1)'], run: ['Laufen', 'var(--s2)'], swim: ['Schwimmen', 'var(--s3)'],
  strength: ['Kraft', 'var(--s4)'], other: ['Sonstiges', 'var(--rest)'],
};
const TABS = { heute: 'Heute', belastung: 'Belastung', erholung: 'Erholung', sport: 'Sportarten', einheiten: 'Einheiten', daten: 'Daten' };
const RANGES = [[30, '30 Tage'], [90, '90 Tage'], [180, '6 Monate'], [365, '1 Jahr']];
const store = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* privat */ } } };
let span = +store.get('span') || 90, data, state, poll;
const tab = () => TABS[location.hash.slice(1)] ? location.hash.slice(1) : 'heute';

const clock = sec => { const m = Math.round(sec / 60); return m < 60 ? `${m} min` : `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')} h`; };
const pace = sec => { if (sec == null) return '–'; const r = Math.round(sec); return `${Math.floor(r / 60)}:${String(r % 60).padStart(2, '0')}`; };
const hours = v => v == null ? '–' : clock(v * 3600);
const signed = (v, d = 0) => v == null ? '–' : (v > 0 ? '+' : '') + num(v, d);
const parsePace = t => { const m = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(t); return m ? +m[1] * 60 + +m[2] : null; };

async function api(path, opt = {}) {
  const init = { method: opt.method || (opt.json ? 'POST' : 'GET'), headers: {} };
  if (opt.json) { init.body = JSON.stringify(opt.json); init.headers['Content-Type'] = 'application/json'; }
  if (opt.body) init.body = opt.body;
  let res;
  try { res = await fetch('/api/' + path, init); } catch { throw new Error('Keine Verbindung zum Server.'); }
  const out = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== 'login') { login(); throw new Error('Bitte anmelden.'); }
  if (!res.ok) throw new Error(typeof out.detail === 'string' ? out.detail : 'Bitte die Eingaben prüfen.');
  return out;
}

function form(fields, label, submit) {
  const err = h('p', { class: 'err small', role: 'alert' });
  const btn = h('button', { class: 'main' }, label);
  return h('form', { async onsubmit(e) {
    e.preventDefault(); btn.disabled = true; err.textContent = '';
    try { await submit(Object.fromEntries(new FormData(e.target))); } catch (x) { err.textContent = x.message; }
    btn.disabled = false;
  } }, ...fields, err, h('div', {}, btn));
}
const field = (label, name, props = {}) => h('label', {}, label, h('input', { name, ...props }));
function action(label, run, cls) {
  const b = h('button', { class: cls, type: 'button', async onclick() {
    b.disabled = true; try { await run(); } catch (e) { alert(e.message); } b.disabled = false;
  } }, label);
  return b;
}

function login() {
  clearTimeout(poll); hideTip();
  root.replaceChildren(h('main', { class: 'login' }, h('h1', {}, 'Sport-Monitor'),
    form([field('Passwort', 'password', { type: 'password', autocomplete: 'current-password', required: true, autofocus: true })],
      'Anmelden', async v => { await api('login', { json: v }); await load(); })));
}

async function load() {
  root.classList.add('busy');
  try {
    [data, state] = await Promise.all([api('dashboard?days=' + span), api('state')]);
    render();
  } catch (e) {
    if (!root.querySelector('.login')) root.replaceChildren(h('div', { class: 'login' }, h('p', {}, e.message), h('div', { class: 'row' }, action('Erneut laden', load))));
  }
  root.classList.remove('busy');
}

function render() {
  hideTip(); clearTimeout(poll);
  const t = data.empty ? 'daten' : tab();
  const view = { heute, belastung, erholung, sport, einheiten, daten }[t]();
  root.replaceChildren(h('div', { class: 'wrap' },
    h('header', {}, h('h1', {}, 'Sport-Monitor'),
      h('nav', { 'aria-label': 'Bereiche' }, Object.entries(TABS).map(([k, n]) => h('button', { 'aria-current': k === t && 'page', disabled: data.empty && k !== 'daten', onclick() { location.hash = k; } }, n))),
      h('button', { async onclick() { await api('logout', { method: 'POST' }); login(); } }, 'Abmelden')),
    state.demo && h('p', { class: 'note' }, 'Demo mit erfundenen Beispieldaten.'),
    !state.demo && state.garmin.needs_login && h('p', { class: 'note' }, 'Garmin verlangt eine neue Anmeldung. Das geht im Bereich Daten.'),
    t !== 'daten' && t !== 'heute' && h('div', { class: 'range', role: 'group', 'aria-label': 'Zeitraum' }, RANGES.map(([n, l]) =>
      h('button', { 'aria-pressed': String(n === span), onclick() { span = n; store.set('span', n); load(); } }, l))),
    h('main', {}, view)));
  const nav = root.querySelector('nav'), here = nav.querySelector('[aria-current]');
  nav.scrollLeft = here.offsetLeft - nav.offsetLeft - 20;
}

const tile = (label, value, unit, sub) => h('div', { class: 'card tile' }, h('p', { class: 'muted small' }, label),
  h('p', { class: 'v' }, value, unit && value !== '–' && h('small', {}, ' ' + unit)), h('p', { class: 'muted small' }, sub || ' '));
const col = (rows, key) => rows.map(r => r[key]);
const dates = () => col(data.recovery, 'date');
const hrvName = () => data.hrv_kind === 'hrv_rmssd' ? 'HRV (rMSSD)' : 'HRV (SDNN)';
function hrvChart(wide) {
  const r = data.recovery;
  return chart({ title: hrvName(), sub: '7-Tage-Schnitt gegen deinen Normalbereich, in ms', x: dates(), wide,
    series: [{ name: '7-Tage-Schnitt', color: 'var(--s1)', values: col(r, 'hrv7') }], band: { name: 'Normalbereich', low: col(r, 'hrv_low'), high: col(r, 'hrv_high') } });
}
function fitnessChart() {
  const f = data.fitness;
  return chart({ title: 'Fitness und Ermüdung', sub: 'Trainingslast pro Tag, gemittelt über 42 und 7 Tage', x: col(f, 'date'), wide: true, zero: true,
    series: [{ name: 'Fitness (CTL)', color: 'var(--s1)', values: col(f, 'ctl'), area: true }, { name: 'Ermüdung (ATL)', color: 'var(--s2)', values: col(f, 'atl') }] });
}

function heute() {
  const { recovery: r, fitness: f, advice: a, readiness, bedtime_spread } = data.now;
  const last = data.recovery.at(-1), rec = r || last;
  const meter = (name, v) => h('div', { class: 'meter' }, h('div', {}, h('span', {}, name), h('span', { class: 'muted' }, v == null ? 'keine Daten' : num(v))),
    h('div', { class: 'bar' }, h('i', { style: `width:${v || 0}%` })));
  return [
    h('section', { class: 'card hero' },
      h('div', {}, h('p', { class: 'muted small' }, 'Recovery' + (r && r.date !== data.today ? ` vom ${day(r.date)}` : ' heute')), h('p', { class: 'num' }, r ? num(r.score) : '–'), h('p', { class: 'muted small' }, 'von 100, normal ist 50 bis 70')),
      h('div', {}, h('p', { class: 'status' }, h('i', { class: a.level }), a.title), h('p', { class: 'muted' }, a.text)),
      h('div', {}, meter('HRV', r?.parts.hrv), meter('Ruhepuls', r?.parts.rhr), meter('Schlaf', r?.parts.sleep))),
    h('div', { class: 'tiles' },
      tile('Schlaf', hours(rec.sleep_h), '', rec.sleep_debt == null ? null : `${hours(rec.sleep_debt)} Defizit in 14 Tagen`),
      tile(hrvName(), num(rec.hrv), 'ms', rec.hrv_low == null ? null : `normal ${num(rec.hrv_low)} bis ${num(rec.hrv_high)}`),
      tile('Ruhepuls', num(rec.rhr), 'bpm', rec.rhr_base == null ? null : `${signed(rec.rhr - rec.rhr_base, 1)} zur 60-Tage-Basis`),
      tile('Trainingsbereitschaft', num(readiness?.value), '', readiness ? 'Wert von Garmin' : 'kommt nur von Garmin'),
      tile('Form (TSB)', signed(f.form), '', f.form < -30 ? 'stark ermüdet' : f.form < -10 ? 'im Aufbau' : f.form <= 5 ? 'neutral' : f.form <= 25 ? 'frisch' : 'Fitness baut ab'),
      tile('Fitness (CTL)', num(f.ctl), '', f.ramp == null ? null : `${signed(f.ramp, 1)} in 7 Tagen`),
      tile('Akut zu chronisch (ACWR)', num(f.acwr, 2), '', f.acwr == null ? 'ab 28 Tagen Verlauf' : f.acwr > 1.5 ? 'stark erhöht' : f.acwr > 1.3 ? 'erhöht' : f.acwr < .8 ? 'niedrig' : 'ausgewogen'),
      tile('Einschlafzeit schwankt', num(bedtime_spread), 'min', 'letzte 14 Nächte')),
    h('h2', {}, `Verlauf, ${RANGES.find(x => x[0] === span)[1]}`), h('div', { class: 'grid' }, fitnessChart(), hrvChart(true)),
  ];
}

function weekBars(title, sub, key, fmt, only, opt = {}) {
  const keys = only || Object.keys(SPORT).filter(k => data.weeks.some(w => w.sports[k]?.[key]));
  return chart({ title, sub, bars: true, x: col(data.weeks, 'week'), xName: 'Woche ab', fmt, ...opt,
    series: keys.map(k => ({ name: SPORT[k][0], color: SPORT[k][1], values: data.weeks.map(w => w.sports[k]?.[key] || 0) })) });
}

function belastung() {
  const f = data.fitness, x = col(f, 'date'), z = data.zones;
  return [h('div', { class: 'grid', style: 'margin-top:12px' }, fitnessChart(),
    chart({ title: 'Form (TSB)', sub: 'Fitness minus Ermüdung, unter -30 wird es riskant', x, zero: true, refs: [{ name: 'Grenze', value: -30 }], series: [{ name: 'Form', color: 'var(--s1)', values: col(f, 'form') }] }),
    chart({ title: 'Akut zu chronisch (ACWR)', sub: 'Last der letzten 7 Tage gegen den 28-Tage-Schnitt', x, fmt: v => num(v, 2), refs: [{ name: 'niedrig', value: .8 }, { name: 'erhöht', value: 1.3 }], series: [{ name: 'ACWR', color: 'var(--s1)', values: col(f, 'acwr') }] }),
    weekBars('Wochenlast', '100 entspricht einer Stunde an der Schwelle', 'load', v => num(v)),
    weekBars('Trainingszeit pro Woche', 'in Stunden', 'hours', v => num(v, v % 1 ? 1 : 0)),
    chart({ title: 'Monotonie', sub: 'Über 2 fehlt der Wechsel zwischen hart und locker', x, fmt: v => num(v, 1), refs: [{ name: 'Grenze', value: 2 }], series: [{ name: 'Monotonie', color: 'var(--s1)', values: col(f, 'monotony') }] }),
    chart({ title: 'Strain', sub: 'Wochenlast mal Monotonie', x, zero: true, series: [{ name: 'Strain', color: 'var(--s1)', values: col(f, 'strain') }] }),
    z ? segments('Intensitätsverteilung', 'Zeit in Pulszonen, polarisiert wären rund 80 % locker', [
      { name: 'Locker (Z1 bis Z2)', color: 'var(--b1)', ink: 'var(--zi1)', value: z[0], detail: clock(z[0]) }, { name: 'Mittel (Z3)', color: 'var(--b2)', value: z[1], detail: clock(z[1]) }, { name: 'Hart (Z4 bis Z5)', color: 'var(--b3)', ink: 'var(--zi3)', value: z[2], detail: clock(z[2]) }], { wide: true })
      : card('Intensitätsverteilung', null, h('p', { class: 'muted' }, 'Noch keine Pulszonen im Zeitraum.'), { wide: true }))];
}

function erholung() {
  const r = data.recovery, x = dates();
  const line = (title, sub, key, opt = {}) => r.some(v => v[key] != null) && chart({ title, sub, x, series: [{ name: opt.name || title, color: 'var(--s1)', values: fill(col(r, key), opt.sparse) }], ...opt });
  const stage = (name, key, color) => ({ name, color, values: col(r, key).map(v => v || 0) });
  const staged = r.some(v => v.sleep_deep_h);
  return [h('div', { class: 'grid', style: 'margin-top:12px' },
    chart({ title: 'Recovery-Score', sub: 'HRV 40 %, Schlaf 35 %, Ruhepuls 25 %, gemessen an deinem Normalbereich', x, wide: true, zero: true, series: [{ name: 'Recovery', color: 'var(--s1)', values: col(r, 'score') }] }),
    hrvChart(),
    chart({ title: 'Ruhepuls', sub: 'in Schlägen pro Minute', x, series: [{ name: 'Ruhepuls', color: 'var(--s1)', values: col(r, 'rhr') }, { name: '60-Tage-Basis', color: 'var(--rest)', values: col(r, 'rhr_base') }] }),
    chart({ title: 'Schlafdauer', sub: 'in Stunden pro Nacht', x, bars: true, wide: true, fmt: v => num(v, v % 1 ? 1 : 0), refs: [{ name: 'Bedarf', value: data.sleep_need }],
      series: staged ? [stage('Tief', 'sleep_deep_h', 'var(--s1)'), stage('REM', 'sleep_rem_h', 'var(--s2)'), stage('Leicht', 'sleep_light_h', 'var(--s3)')] : [stage('Schlaf', 'sleep_h', 'var(--s1)')] }),
    chart({ title: 'Schlafdefizit', sub: 'Summe der fehlenden Stunden in 14 Tagen', x, zero: true, fmt: v => num(v, v % 1 ? 1 : 0), series: [{ name: 'Defizit', color: 'var(--s1)', values: col(r, 'sleep_debt') }] }),
    line('Schlafscore', 'Wert von Garmin', 'sleep_score'),
    line('Einschlafzeit', 'Uhrzeit', 'bedtime', { fmt: v => pace(((v + 24) % 24) * 60) }),
    line('Trainingsbereitschaft', 'Wert von Garmin am Morgen', 'readiness'),
    line('Stress', 'Tagesmittel von Garmin', 'stress'), line('Body Battery', 'Höchstwert des Tages', 'body_battery'),
    line('Atemfrequenz', 'Atemzüge pro Minute', 'respiration', { fmt: v => num(v, 1) }), line('Sauerstoffsättigung', 'in Prozent', 'spo2', { fmt: v => num(v, 1) }),
    line('Gewicht', 'in kg', 'weight', { fmt: v => num(v, 1), sparse: true }), line('Körperfett', 'in Prozent', 'body_fat', { fmt: v => num(v, 1), sparse: true }),
    line('Schritte', 'pro Tag', 'steps', { zero: true }))];
}
// Selten gemessene Werte (Gewicht, VO2max) werden bis zur nächsten Messung fortgeschrieben.
function fill(values, sparse) { let last = null; return sparse ? values.map(v => last = v ?? last) : values; }

function sport() {
  const acts = data.activities.slice().reverse(), of = k => acts.filter(a => a.sport === k), n = data.now, th = data.thresholds;
  const dots = (list, k, title, sub, key, opt = {}) => { const l = list.filter(a => a[key] != null); return chart({ title, sub, x: l.map(a => a.date), series: [{ name: opt.name || title, color: SPORT[k][1], values: col(l, key), dots: true }], ...opt }); };
  const vo2 = key => chart({ title: 'VO₂max', sub: 'in ml pro kg und Minute', x: dates(), fmt: v => num(v, 1), series: [{ name: 'VO₂max', color: SPORT[key === 'vo2max_run' ? 'run' : 'ride'][1], values: fill(col(data.recovery, key), true) }] });
  const sum = (l, k) => l.reduce((a, b) => a + (b[k] || 0), 0);
  const section = (name, list, tiles, ...cards) => list.length ? [h('h2', {}, name), h('div', { class: 'tiles' }, tiles), h('div', { class: 'grid', style: 'margin-top:16px' }, cards)] : [];
  const ride = of('ride'), run = of('run'), swim = of('swim'), str = of('strength'), S = data.strength, w = n.weight?.value;
  const useMuscles = S.muscles.filter(m => S.weeks.some(x => x.sets[m]));
  const inEst = k => th.estimated.includes(k) ? 'geschätzt' : 'eingestellt';
  const out = [
    ...section('Radfahren', ride, [
      tile('FTP', num(th.ftp), 'W', th.ftp ? 'eingestellt' : 'im Bereich Daten eintragen'), tile('Leistungsgewicht', th.ftp && w ? num(th.ftp / w, 2) : '–', 'W/kg', w ? `bei ${num(w, 1)} kg` : 'Gewicht fehlt'),
      tile('FTP aus Bestwerten', num(data.ride.eftp), 'W', '95 % der besten 20 min in 90 Tagen'), tile('Umfang', num(sum(ride, 'distance') / 1000), 'km', `${ride.length} Fahrten, ${num(sum(ride, 'elevation'))} hm`)],
      chart({ title: 'Leistungskurve', sub: 'Beste Durchschnittsleistung in Watt', x: col(data.ride.curve, 'label'), label: v => v, tipLabel: v => v, xName: 'Dauer', none: 'Noch keine Leistungsdaten im Zeitraum.', series: [{ name: 'Dieser Zeitraum', color: 'var(--s1)', values: col(data.ride.curve, 'now') }, ...(data.ride.curve.some(c => c.before) ? [{ name: 'Zeitraum davor', color: 'var(--rest)', values: col(data.ride.curve, 'before') }] : [])] }),
      weekBars('Kilometer pro Woche', null, 'km', v => num(v), ['ride']),
      dots(ride, 'ride', 'Effizienz', 'Watt pro Herzschlag, höher ist besser', 'ef', { fmt: v => num(v, 2) }),
      dots(ride, 'ride', 'Aerobe Entkopplung', 'Unter 5 % gilt die Grundlage als stabil', 'decoupling', { fmt: v => num(v, 1), refs: [{ name: 'Ziel', value: 5 }] }), vo2('vo2max_ride')),
    ...section('Laufen', run, [
      tile('Schwellenpace', pace(th.run_pace), '/km', th.run_pace ? 'eingestellt' : 'im Bereich Daten eintragen'), tile('Schwellenpuls', num(th.lthr), 'bpm', th.lthr ? inEst('lthr') : null),
      tile('VO₂max', num(n.vo2max_run?.value, 1), '', n.vo2max_run && day(n.vo2max_run.date)), tile('Umfang', num(sum(run, 'distance') / 1000), 'km', `${run.length} Läufe, längster ${num(Math.max(0, ...col(run, 'distance')) / 1000, 1)} km`)],
      dots(run, 'run', 'Pace', 'Minuten pro km, oben ist schneller', 'pace', { fmt: pace, flip: true }),
      weekBars('Kilometer pro Woche', null, 'km', v => num(v), ['run']),
      dots(run, 'run', 'Effizienz', 'Meter pro Herzschlag, höher ist besser', 'ef', { fmt: v => num(v, 2) }),
      dots(run, 'run', 'Aerobe Entkopplung', 'Unter 5 % gilt die Grundlage als stabil', 'decoupling', { fmt: v => num(v, 1), refs: [{ name: 'Ziel', value: 5 }] }),
      dots(run, 'run', 'Schrittfrequenz', 'Schritte pro Minute', 'cadence'), vo2('vo2max_run')),
    ...section('Schwimmen', swim, [
      tile('Schwellentempo (CSS)', pace(th.swim_css), '/100 m', th.swim_css ? 'eingestellt' : 'im Bereich Daten eintragen'), tile('Ø Pace', pace(swim.length ? sum(swim, 'duration') && sum(swim.filter(a => a.pace), 'pace') / (swim.filter(a => a.pace).length || 1) || null : null), '/100 m', 'im Zeitraum'),
      tile('Umfang', num(sum(swim, 'distance') / 1000, 1), 'km', `${swim.length} Einheiten`), tile('Zeit', clock(sum(swim, 'duration')), '', 'im Zeitraum')],
      dots(swim, 'swim', 'Pace', 'Minuten pro 100 m, oben ist schneller', 'pace', { fmt: pace, flip: true }),
      dots(swim, 'swim', 'SWOLF', 'Züge plus Sekunden pro Bahn, niedriger ist besser', 'swolf', { fmt: v => num(v, 1) }),
      weekBars('Kilometer pro Woche', null, 'km', v => num(v, v % 1 ? 1 : 0), ['swim'], { wide: true })),
    ...section('Kraft', str, [
      tile('Einheiten', num(str.length), '', clock(sum(str, 'duration'))), tile('Volumen', num(sum(S.weeks, 'volume') / 1000, 1), 't', 'Gewicht mal Wiederholungen'),
      tile('Sätze', num(S.weeks.reduce((a, x) => a + Object.values(x.sets).reduce((p, q) => p + q, 0), 0)), '', 'im Zeitraum'), tile('Übungen mit 1RM', num(S.lifts.length), '', 'die häufigsten')],
      chart({ title: 'Sätze pro Muskelgruppe und Woche', x: col(S.weeks, 'week'), xName: 'Woche ab', bars: true, none: 'Keine Satzdaten. Die liefert nur Garmin.', series: useMuscles.map(m => ({ name: m, color: `var(--s${S.muscles.indexOf(m) + 1})`, values: S.weeks.map(x => x.sets[m] || 0) })) }),
      chart({ title: 'Volumen pro Woche', sub: 'in kg', x: col(S.weeks, 'week'), xName: 'Woche ab', bars: true, none: 'Keine Satzdaten. Die liefert nur Garmin.', series: [{ name: 'Volumen', color: SPORT.strength[1], values: col(S.weeks, 'volume') }] }),
      ...S.lifts.map(l => chart({ title: l.name, sub: 'Geschätztes 1RM in kg', x: col(l.points, 'date'), fmt: v => num(v, v % 1 ? 1 : 0), series: [{ name: '1RM', color: SPORT.strength[1], values: col(l.points, 'e1rm') }] }))),
  ];
  return out.length ? out : h('p', { class: 'note' }, 'Keine Einheiten im Zeitraum.');
}

function einheiten() {
  const rows = data.activities;
  if (!rows.length) return h('p', { class: 'note' }, 'Keine Einheiten im Zeitraum.');
  const tempo = a => a.sport === 'ride' ? (a.np || a.avg_power ? `${num(a.np || a.avg_power)} W` : a.pace ? `${num(3600 / a.pace, 1)} km/h` : '–') : a.pace && ['run', 'swim'].includes(a.sport) ? `${pace(a.pace)} ${a.sport === 'swim' ? '/100 m' : '/km'}` : '–';
  return h('section', { class: 'card', style: 'margin-top:12px' }, h('div', { class: 'scroll full', tabindex: 0 }, makeTable({
    head: ['Einheit', 'Datum', 'Dauer', 'Distanz', 'Leistung/Pace', 'Ø Puls', 'Last', 'Berechnet aus', 'Quelle'],
    rows: rows.map(a => [h('span', {}, h('i', { class: 'dot', style: `background:${SPORT[a.sport][1]}` }), `${a.name || 'Training'} (${SPORT[a.sport][0]})`), day(a.date, true), clock(a.duration), a.distance ? `${num(a.distance / 1000, 1)} km` : '–', tempo(a), num(a.avg_hr), num(a.load), a.method, a.source === 'garmin' ? 'Garmin' : 'Apple Health']),
  })));
}

function daten() {
  const g = state.garmin, a = state.apple, imp = a.import, off = state.demo;
  if (g.running || imp.running) poll = setTimeout(async () => {
    const typing = document.activeElement?.tagName === 'INPUT';
    if (tab() !== 'daten' && !data.empty) return;
    try { if (typing) { state = await api('state'); poll = setTimeout(load, 5000); } else await load(); } catch { /* wird angezeigt */ }
  }, 5000);
  const stamp = t => t ? new Date(t).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' }) : 'noch nie';
  const after = async () => { await load(); };
  const loginForm = () => g.mfa_pending
    ? form([field('Code von Garmin (E-Mail, SMS oder App)', 'code', { inputmode: 'numeric', autocomplete: 'one-time-code', required: true })], 'Code bestätigen', async v => { await api('garmin/mfa', { json: v }); await after(); })
    : form([field('E-Mail bei Garmin', 'email', { type: 'email', autocomplete: 'off', required: true }), field('Passwort bei Garmin', 'password', { type: 'password', autocomplete: 'off', required: true })], 'Garmin verbinden', async v => { await api('garmin/connect', { json: v }); await after(); });
  const garminCard = card('Garmin Connect', null, h('div', {},
    off ? h('p', { class: 'muted' }, 'In der Demo abgeschaltet.') : [
      g.connected && [h('p', {}, g.running ? 'Abgleich läuft …' : `Letzter Abgleich: ${stamp(g.last_sync)}`),
        h('p', { class: 'muted small' }, `${num(state.activities.garmin || 0)} Einheiten, ${num(state.nights.garmin || 0)} Nächte.` + (g.backfill_until && g.backfill_until > g.backfill_goal ? ` Historie geladen bis ${day(g.backfill_until, true)}, Ziel ${day(g.backfill_goal, true)}.` : '')),
        g.skipped.length > 0 && h('p', { class: 'muted small' }, 'Nicht abrufbar: ' + g.skipped.join(', '))],
      g.error && h('p', { class: 'err' }, g.error),
      (!g.connected || g.needs_login) && [h('p', { class: 'muted small' }, 'Dein Passwort wird nur für diese Anmeldung benutzt und nicht gespeichert. Der Zugang läuft über eine inoffizielle Schnittstelle, die Garmin jederzeit ändern kann.'), loginForm()],
      g.connected && h('div', { class: 'row' }, !g.needs_login && action('Jetzt abgleichen', async () => { await api('garmin/sync', { method: 'POST' }); setTimeout(after, 600); }), action('Trennen', async () => { if (confirm('Garmin trennen? Bereits geladene Daten bleiben erhalten.')) { await api('garmin/disconnect', { method: 'POST' }); await after(); } }))]));
  const file = h('input', { type: 'file', accept: '.zip,.xml', 'aria-label': 'Exportdatei auswählen' });
  const appleCard = card('Apple Health', null, h('div', {},
    off ? h('p', { class: 'muted' }, 'In der Demo abgeschaltet.') : [
      h('p', { class: 'muted small' }, `${num(state.activities.apple || 0)} Einheiten, ${num(state.nights.apple || 0)} Nächte. Letzter Push: ${stamp(a.last_push)}`),
      h('p', { style: 'margin-top:12px' }, h('strong', {}, 'Historie einmalig einlesen')),
      h('p', { class: 'muted small' }, 'Am iPhone: Health, Profilbild, "Alle Gesundheitsdaten exportieren". Dann die ZIP-Datei hier hochladen.'),
      imp.running ? h('p', { class: 'note' }, 'Import läuft …') : h('div', { class: 'row' }, file, action('Hochladen', async () => { if (!file.files[0]) throw new Error('Bitte zuerst eine Datei auswählen.'); await api('apple/export', { method: 'PUT', body: file.files[0] }); await after(); }, 'main')),
      imp.error && h('p', { class: 'err' }, imp.error),
      imp.result && h('p', { class: 'small' }, `Eingelesen: ${num(imp.result.days)} Tage und ${num(imp.result.workouts)} Einheiten.`),
      h('p', { style: 'margin-top:16px' }, h('strong', {}, 'Laufend übertragen')),
      h('p', { class: 'muted small' }, 'Mit der iPhone-App Health Auto Export: Automation vom Typ REST API anlegen, Format JSON, Workouts in Version 2.'),
      h('p', { class: 'small', style: 'margin-top:8px' }, 'URL'), h('code', {}, location.origin + '/api/ingest/apple'),
      h('p', { class: 'small' }, 'Header "Authorization"'), h('code', {}, 'Bearer ' + a.token),
      action('Neuen Token erzeugen', async () => { if (confirm('Der alte Token funktioniert danach nicht mehr. Fortfahren?')) { await api('apple/token', { method: 'POST' }); await after(); } })]));
  const thForm = form([h('div', { class: 'fields' },
    field('Gültig ab', 'valid_from', { type: 'date', required: true, value: data.today }), field('FTP (W)', 'ftp', { type: 'number' }), field('Schwellenpuls', 'lthr', { type: 'number' }), field('Maximalpuls', 'max_hr', { type: 'number' }),
    field('Schwellenpace /km', 'run_pace', { placeholder: '4:30' }), field('CSS /100 m', 'swim_css', { placeholder: '1:45' }))], 'Speichern', async v => {
    const body = { valid_from: v.valid_from };
    for (const k of ['ftp', 'lthr', 'max_hr']) if (v[k]) body[k] = +v[k];
    for (const k of ['run_pace', 'swim_css']) if (v[k].trim()) { body[k] = parsePace(v[k]); if (!body[k]) throw new Error('Pace bitte als Minuten:Sekunden eintragen, zum Beispiel 4:30.'); }
    await api('thresholds', { json: body }); await after();
  });
  const thCard = card('Schwellenwerte', 'Grundlage der Trainingslast. Jeder Eintrag gilt ab seinem Datum, der erste auch für alle Einheiten davor.', h('div', {},
    state.thresholds.length > 0 && h('div', { class: 'scroll' }, makeTable({ head: ['Gültig ab', 'FTP', 'Schwellenpuls', 'Maximalpuls', 'Pace /km', 'CSS /100 m', 'Herkunft', ''],
      rows: state.thresholds.map(t => [day(t.valid_from, true), num(t.ftp), num(t.lthr), num(t.max_hr), pace(t.run_pace), pace(t.swim_css), t.origin, off ? '' : action('Löschen', async () => { await api('thresholds/' + t.valid_from, { method: 'DELETE' }); await after(); })]) })),
    !off && thForm), { wide: true });
  const sleepCard = card('Schlafbedarf', 'Maßstab für Schlafdefizit und Recovery-Score', off ? h('p', {}, `${num(state.sleep_need, 1)} Stunden`) :
    form([field('Stunden pro Nacht', 'hours', { type: 'number', step: '0.25', min: 5, max: 11, value: state.sleep_need, required: true })], 'Speichern', async v => { await api('sleep-need', { json: { hours: +v.hours } }); await after(); }));
  return [data.empty && h('p', { class: 'note' }, 'Verbinde zuerst eine Datenquelle. Danach füllen sich die anderen Bereiche von selbst.'),
    h('div', { class: 'grid', style: 'margin-top:16px' }, garminCard, appleCard, thCard, sleepCard)];
}

addEventListener('hashchange', () => { if (data) { render(); scrollTo(0, 0); } });
load();

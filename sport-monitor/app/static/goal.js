// Ziel: Hauptrennen, Prognose und ein Belastungsvorschlag bis zum Renntag.
import { h, num, day, panel, timeChart } from './charts.js';
import * as S from './stats.js';
import { SPORT, pace, signed, parseTime, api, form, field, action, tile, formText } from './ui.js';

const KIND = { run: 'Laufen', ride: 'Radfahren', swim: 'Schwimmen', tri: 'Triathlon' };
const taper = g => g.sport === 'tri' || (g.sport === 'run' && g.km >= 30) ? 21 : 14;

/** Zeit nach heutigem Stand. Beim Rad und Triathlon hängt sie zu sehr von der Strecke ab. */
function outlook(data, g) {
  const th = data.thresholds, base = g.sport === 'run' ? th.run_pace : g.sport === 'swim' && th.swim_css ? th.swim_css * 10 : null;
  return base && g.km ? { base, sec: S.raceTime(base, g.km) } : null;
}
const left = (data, g) => S.num(g.date) - S.num(data.today);
const span = d => d >= 21 ? [num(Math.floor(d / 7)), 'Wochen'] : [num(d), d === 1 ? 'Tag' : 'Tage'];

/** Bestzeit, heutiger Stand und Ziel auf einer Linie. */
function track(g, now) {
  const all = [['Bestzeit', g.best_s], ['Stand heute', now?.sec], ['Ziel', g.target_s]].filter(p => p[1]);
  if (all.length < 2) return null;
  const v = all.map(p => p[1]), lo = Math.min(...v), hi = Math.max(...v), x = s => hi === lo ? 50 : 8 + 84 * (hi - s) / (hi - lo);
  // Liegen zwei Zeiten dicht beieinander, rücken die Beschriftungen auseinander.
  const pos = S.spread(all.map(p => x(p[1])), 26, 8, 92);
  return h('div', { class: 'track' }, h('div', { class: 'rail' }), all.map(([n, s], i) => h('div', { class: 'stop' + (n === 'Stand heute' ? ' now' : ''), style: `left:${pos[i]}%` }, h('i'), h('b', {}, pace(s)), h('span', {}, n))));
}

export function goalTeaser(data) {
  const g = data.goal, d = g && left(data, g);
  if (!g) return panel('Dein Hauptziel', 'Trage dein wichtigstes Rennen ein. Du siehst dann Prognose, Trainingsphasen und einen Weg bis zum Start.', h('a', { href: '#ziel' }, 'Ziel eintragen'));
  if (d < 0) return panel(g.name, `Das Rennen war am ${day(g.date, { year: 'numeric' })}.`, h('a', { href: '#ziel' }, 'Neues Ziel eintragen'));
  const now = outlook(data, g), ph = S.phases(data.today, g.date, taper(g))[0], [n, unit] = span(d);
  return panel(g.name, `${day(g.date, { weekday: 'long', month: 'long', year: 'numeric' })}`, h('div', {},
    d === 0 ? h('p', { class: 'v' }, 'Heute ist Renntag') : h('p', { class: 'v' }, n, h('small', {}, ` ${unit}${ph ? `, gerade ${ph.name}` : ''}`)), track(g, now), h('p', { class: 'links' }, h('a', { href: '#ziel' }, 'Weg zum Ziel ansehen'))));
}

function goalForm(data, reload) {
  const g = data.goal || {}, t = v => v ? pace(v) : '';
  const select = h('select', { name: 'sport' }, Object.entries(KIND).map(([k, n]) => h('option', { value: k, selected: k === (g.sport || 'run') }, n)));
  return h('div', {}, form([h('div', { class: 'fields' }, field('Name', 'name', { required: true, maxlength: 60, value: g.name || '' }), field('Datum', 'date', { type: 'date', required: true, min: data.today, value: g.date || '' }), h('label', {}, 'Sportart', select),
    field('Distanz in km', 'km', { type: 'number', step: 'any', min: 0.1, value: g.km || '' }), field('Zielzeit', 'target_s', { placeholder: '3:20:00', value: t(g.target_s) }), field('Bestzeit', 'best_s', { placeholder: '3:31:30', value: t(g.best_s) }), field('Zielfitness (optional)', 'target_ctl', { type: 'number', min: 5, max: 250, value: g.target_ctl || '' }))],
  'Ziel speichern', async v => {
    const body = { name: v.name.trim(), date: v.date, sport: v.sport };
    if (!body.name) throw new Error('Bitte einen Namen eintragen.');
    for (const k of ['km', 'target_ctl']) if (v[k]) body[k] = +v[k];
    for (const k of ['target_s', 'best_s']) if (v[k].trim()) { body[k] = parseTime(v[k]); if (!body[k]) throw new Error('Zeiten bitte als Stunden:Minuten:Sekunden oder Minuten:Sekunden eintragen, zum Beispiel 3:20:00.'); }
    // 3:10 heißt 3 Minuten 10. Beim Marathon war sicher 3:10:00 gemeint.
    const limit = { run: 7, ride: 20, swim: 2.2, tri: 14 }[v.sport];
    for (const k of ['target_s', 'best_s']) if (body.km && body[k] && body.km * 1000 / body[k] > limit) throw new Error(`${v[k].trim()} ist für ${num(body.km, body.km % 1 ? 1 : 0)} km zu schnell. Meinst du ${v[k].trim()}:00?`);
    await api('goal', { json: body }); await reload();
  }), data.goal && h('p', { class: 'links' }, action('Ziel löschen', async () => { if (confirm('Dieses Ziel löschen?')) { await api('goal', { method: 'DELETE' }); await reload(); } })));
}

export function ziel(data, reload) {
  const g = data.goal, d = g && left(data, g);
  if (!g || d < 0) return [h('h2', { class: 'first' }, g ? `${g.name} ist geschafft. Was kommt als Nächstes?` : 'Worauf trainierst du hin?'), panel('Hauptziel', 'Zielzeit und Bestzeit sind freiwillig.', goalForm(data, reload))];
  const T = taper(g), now = outlook(data, g), ph = S.phases(data.today, g.date, T), plan = S.goalPlan(data.days, g.date, g.target_ctl, T), days = data.days, last = days.at(-1), [n, unit] = span(d);
  const acts = data.activities.filter(a => a.sport === g.sport && a.distance && a.date > S.addDays(data.today, -42)), long = acts.reduce((m, a) => a.distance > (m?.distance || 0) ? a : m, null);
  const need = now && g.target_s ? S.neededPace(g.target_s, g.km) : null, per = g.sport === 'swim' ? 10 : 1, unitPace = per === 10 ? '/100 m' : '/km';
  const top = h('div', { class: 'goalhead' }, h('div', {}, h('h2', { class: 'first' }, g.name), h('p', { class: 'sub' }, `${KIND[g.sport]}${g.km ? `, ${num(g.km, g.km % 1 ? 1 : 0)} km` : ''}, ${day(g.date, { weekday: 'long', month: 'long', year: 'numeric' })}`)), track(g, now));
  const say = need && h('p', { class: 'say' }, need >= now.base ? `Deine Schwellenpace von ${pace(now.base / per)} ${unitPace} reicht für ${pace(g.target_s)}.` : `Für ${pace(g.target_s)} brauchst du etwa ${pace(need / per)} ${unitPace} an der Schwelle. Heute sind es ${pace(now.base / per)}, also fehlen ${num((now.base - need) / per)} Sekunden pro ${per === 10 ? '100 m' : 'Kilometer'}.`, g.sport === 'run' && g.km > 30 && ' Beim Marathon zählen zusätzlich die langen Läufe.');
  const race = plan?.rows.at(-1);
  const tiles = h('div', { class: 'tiles' },
    tile('Bis zum Start', n, unit, ph[0] ? `Jetzt ${ph[0].name}, bis ${day(ph[0].to)}` : null),
    now ? tile('Stand heute', pace(now.sec), null, g.target_s ? now.sec <= g.target_s ? `${pace(g.target_s - now.sec)} schneller als dein Ziel` : `${pace(now.sec - g.target_s)} über dem Ziel` : 'Aus deiner Schwellenpace') : tile('Zielzeit', g.target_s ? pace(g.target_s) : '–', null, g.sport === 'ride' || g.sport === 'tri' ? 'Eine Prognose hinge zu sehr von der Strecke ab' : 'Für eine Prognose fehlen Schwelle oder Distanz'),
    g.sport === 'tri' ? tile('Stunden pro Woche', num(S.sum(S.within(data.activities, S.addDays(data.today, -27), data.today), 'duration') / 4 / 3600, 1), 'h', 'Schnitt der letzten 4 Wochen') : tile(g.sport === 'ride' ? 'Längste Fahrt' : g.sport === 'run' ? 'Längster Lauf' : 'Längstes Schwimmen', long ? num(long.distance / 1000, 1) : '–', 'km', long ? g.km ? `${num(long.distance / 10 / g.km)} % der Renndistanz, letzte 6 Wochen` : `Am ${day(long.date)}` : 'Keine Einheit in 6 Wochen'),
    tile('Fitness heute', num(last.ctl), null, plan && `Ziel ${num(plan.aim)}${g.target_ctl ? '' : ' (Vorschlag)'}`),
    tile('Fitness im Plan', plan ? num(plan.peak) : '–', null, plan && (plan.reached ? 'Höchster Stand vor dem Tapering' : 'Dein Ziel ist in dieser Zeit nicht sinnvoll erreichbar')),
    tile('Form am Renntag', race ? signed(race.ctl - race.atl) : '–', null, race && formText(race.ctl - race.atl)));
  if (!plan) return [top, say, tiles, details(data, reload)];
  const from = S.addDays(data.today, -60), start = { d: data.today, v: last.ctl }, keep = S.forecast(days, S.presetPlan(days, 'keep', plan.rows.length)), total = S.num(g.date) - S.num(data.today);
  const strip = h('div', { class: 'phases' }, ph.map((p, i) => { const len = S.num(p.to) - S.num(p.from); return h('div', { style: `flex:${len} 1 0`, class: i ? '' : 'on' }, h('b', {}, len / total > .09 ? p.name : ''), h('span', {}, len / total > .09 ? `ab ${day(p.from)}` : '')); }));
  const weekly = new Map(), done = new Map(), mon = S.monday(data.today);
  for (const r of plan.rows) { const w = S.monday(r.date); weekly.set(w, (weekly.get(w) || 0) + r.load); }
  for (const r of S.within(days, S.addDays(mon, -42), data.today)) { const w = S.monday(r.date); done.set(w, (done.get(w) || 0) + r.load); }
  const pts = m => [...m].map(([k, v]) => ({ d: k, v }));
  return [top, say, tiles, panel('Phasen bis zum Start', 'Rückwärts vom Renntag gerechnet', strip), h('div', { class: 'grid' },
    timeChart({ title: 'Fitness bis zum Renntag', sub: 'Mit dem Vorschlag unten, und wenn du weitermachst wie bisher', from, to: S.addDays(g.date, -1), at: data.today, wide: true, height: 260, refs: [{ name: 'Ziel', value: plan.aim }], layers: [
      { type: 'line', name: 'Fitness', color: 'var(--fit)', fill: true, points: days.map(r => ({ d: r.date, v: r.ctl })) },
      { type: 'line', name: 'Vorschlag', color: 'var(--fit)', dash: true, points: [start, ...plan.rows.map(r => ({ d: r.date, v: r.ctl }))] },
      { type: 'line', name: 'Weiter wie bisher', color: 'var(--rest)', dash: true, points: [start, ...keep.map(r => ({ d: r.date, v: r.ctl }))] }] }),
    timeChart({ title: 'Last pro Woche', sub: 'Drei Wochen steigern, eine entlasten, dann Tapering. Ein Vorschlag, kein Muss.', from: S.addDays(mon, -42), to: S.monday(S.addDays(g.date, -1)), at: mon, unit: 7, wide: true, layers: [{ type: 'bars', name: 'Trainiert', color: 'var(--fit)', points: pts(done) }, { type: 'bars', name: 'Vorschlag', color: 'var(--plan)', points: pts(weekly) }] })),
  details(data, reload)];
}
const details = (data, reload) => h('details', { class: 'edit' }, h('summary', {}, 'Ziel ändern'), goalForm(data, reload));

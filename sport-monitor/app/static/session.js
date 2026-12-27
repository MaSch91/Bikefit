// Auswertung einer einzelnen Einheit: Verläufe, markierter Abschnitt, Zonen, Splits, Vergleich.
import { h, num, day, panel, makeTable, streams } from './charts.js';
import * as S from './stats.js';
import { SPORT, COLORS, clock, pace, signed, api, tile, zoneBar } from './ui.js';

const cache = new Map();
const kmh = v => num(v * 3.6, 1) + ' km/h', mpk = v => pace(1000 / v) + ' /km';
const mark = sec => pace(sec);

export function einheit(data, id) {
  const a = data.activities.find(x => x.id === id);
  if (!a) return h('p', { class: 'empty' }, 'Diese Einheit gibt es nicht mehr. ', h('a', { href: '#einheiten' }, 'Zu allen Einheiten'));
  const body = h('div', { class: 'session' }, h('p', { class: 'empty' }, 'Verlauf wird geladen …')), ride = a.sport === 'ride';
  const show = st => body.replaceChildren(st.t?.length > 10 ? analysis(data, a, st) : h('p', { class: 'empty' }, ['ride', 'run'].includes(a.sport) ? a.source === 'garmin' ? 'Für diese Einheit liegt noch kein Verlauf vor. Garmin wird nach und nach abgefragt, die neuesten zuerst.' : 'Apple Health überträgt für Einheiten keinen Verlauf.' : 'Verläufe gibt es für Rad und Laufen.'));
  if (cache.has(id)) show(cache.get(id));
  else { const [src, ...ext] = id.split(':'); api(`stream/${src}/${encodeURIComponent(ext.join(':'))}`).then(st => { if (st.t) cache.set(id, st); show(st); }, e => body.replaceChildren(h('p', { class: 'err' }, e.message))); }
  const list = data.activities, at = list.indexOf(a), link = (x, text) => x ? h('a', { href: '#einheit/' + x.id }, text) : null;
  return [h('div', { class: 'sessionhead' }, h('div', {}, h('h2', { class: 'first' }, h('i', { class: 'dot', style: `background:${COLORS[a.sport]}` }), a.name || SPORT[a.sport][0]), h('p', { class: 'sub' }, `${day(a.date, { weekday: 'long', month: 'long', year: 'numeric' })}, ${a.start.slice(11, 16)} Uhr`)), h('p', { class: 'links' }, link(list[at - 1], '‹ Davor'), link(list[at + 1], 'Danach ›'))),
    h('div', { class: 'tiles' }, tile('Dauer', clock(a.duration), null, a.distance ? `${num(a.distance / 1000, 1)} km${a.elevation ? `, ${num(a.elevation)} Höhenmeter` : ''}` : null), tile('Last', num(a.load), null, `Berechnet aus ${a.method}`), tile('Puls', num(a.avg_hr), 'bpm', a.max_hr && `Maximal ${num(a.max_hr)}`),
      ride && (a.np || a.avg_power) ? tile('Leistung', num(a.np || a.avg_power), 'W', `${a.np ? 'Normalized Power' : 'Im Schnitt'}${data.thresholds.ftp ? `, ${num((a.np || a.avg_power) / data.thresholds.ftp * 100)} % der FTP` : ''}`) : a.pace ? tile(ride ? 'Tempo' : 'Pace', ride ? num(3600 / a.pace, 1) : pace(a.pace), ride ? 'km/h' : a.sport === 'swim' ? '/100 m' : '/km', 'Im Schnitt') : tile('Kalorien', num(a.calories), 'kcal'),
      (ride || a.sport === 'run') && [tile('Effizienz', num(a.ef, 2), null, a.ef ? ride ? 'Watt je Herzschlag' : 'Meter je Herzschlag' : 'Braucht Puls und Tempo'), tile('Entkopplung', num(a.decoupling, 1), '%', a.decoupling == null ? 'Ab 40 Minuten mit Verlauf' : a.decoupling <= 5 ? 'Stabil, Ziel bis 5 %' : 'Puls stieg gegenüber dem Tempo')]),
    body, compare(data, a), a.lifts?.length > 0 && panel('Übungen', null, h('div', { class: 'scroll' }, makeTable({ head: ['Übung', 'Sätze', 'Wdh.', 'Volumen', '1RM'], rows: a.lifts.map(l => [l.name, num(l.sets), num(l.reps), num(l.volume) + ' kg', l.e1rm ? num(l.e1rm, 1) + ' kg' : '–']) })))];
}

function analysis(data, a, st) {
  const ride = a.sport === 'ride', max = data.thresholds.max_hr, speed = ride ? kmh : mpk;
  const moving = st.speed?.map(v => v > (ride ? 1 : .7) ? (ride ? v : 1000 / v) : null);
  const lanes = [
    st.hr && { name: 'Puls', values: st.hr, fmt: v => num(v) + ' bpm', color: 'var(--fat)', min: 30, lines: max ? [.6, .7, .8, .9].map((f, i) => ({ v: max * f, name: `Zone ${i + 2}` })) : [] },
    st.power && { name: 'Leistung', values: st.power, fmt: v => num(v) + ' W', color: 'var(--fit)', min: 60, lines: data.thresholds.ftp ? [{ v: data.thresholds.ftp, name: 'FTP' }] : [] },
    moving && { name: ride ? 'Tempo' : 'Pace', values: moving, fmt: ride ? kmh : v => pace(v) + ' /km', color: ride ? 'var(--ink2)' : 'var(--fit)', flip: !ride, min: ride ? 3 : 40 },
    st.elevation && { name: 'Höhe', values: st.elevation, fmt: v => num(v) + ' m', color: 'var(--rest)', fill: true, min: 30 },
  ].filter(Boolean);
  const out = h('div', { class: 'section' }), zones = h('div');
  const tell = sel => {
    const [i, j] = sel || [0, st.t.length - 1], c = S.section(st, i, j), all = S.section(st), facts = [['Dauer', mark(c.sec)], ['Distanz', c.dist && num(c.dist / 1000, 2) + ' km'], ['Puls', c.hr && num(c.hr) + ' bpm'], ['Leistung', c.power && num(c.power) + ' W'], [ride ? 'Tempo' : 'Pace', c.speed && speed(c.speed)], ['Anstieg', c.up != null && num(c.up) + ' m'], ['Kadenz', c.cadence && num(c.cadence)]].filter(f => f[1]);
    out.replaceChildren(h('p', { class: 'label' }, sel ? `Abschnitt ab ${mark(st.t[i])}${c.hr && all.hr ? `, Puls ${signed(c.hr - all.hr)} zum Schnitt` : ''}` : 'Ganze Einheit. Ziehe im Diagramm, um einen Abschnitt auszuwerten.'), h('dl', {}, facts.map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v)))));
    const z = max && st.hr ? S.hrZones(st, max, i, j) : null, sum = z?.reduce((p, q) => p + q, 0);
    zones.replaceChildren(sum ? h('ul', { class: 'zonelist' }, z.map((v, k) => h('li', {}, h('span', {}, `Zone ${k + 1}`), h('span', { class: 'sub' }, k ? `ab ${num(max * (.5 + k / 10))}` : `unter ${num(max * .6)}`), h('span', { class: 'barbox' }, h('i', { style: `transform:scaleX(${v / sum})` })), h('b', {}, mark(v)))).reverse()) : h('p', { class: 'empty' }, 'Dafür fehlen Puls oder Maximalpuls.'));
  };
  tell(null);
  const len = ride ? (a.distance > 60000 ? 10000 : 5000) : 1000, sp = S.splits(st, len), sp1 = sp.map(x => x.speed), lo = Math.min(...sp1) * .85, hi = Math.max(...sp1);
  return h('div', {}, panel('Verlauf', null, h('div', {}, streams({ t: st.t, lanes, label: mark, pick: tell }), out)), h('div', { class: 'grid' },
    panel('Zeit in Pulszonen', 'Zonen aus deinem Maximalpuls, folgt der Markierung', zones),
    sp.length > 1 && panel(ride ? `Je ${len / 1000} Kilometer` : 'Kilometer für Kilometer', null, h('div', { class: 'scroll' }, h('ul', { class: 'splits' }, sp.map((x, i) => h('li', {}, h('span', {}, x.dist < len * .95 ? num((len * i + x.dist) / 1000, 1) : num(len * (i + 1) / 1000)), h('span', { class: 'barbox' }, h('i', { style: `transform:scaleX(${(x.speed - lo) / (hi - lo)})` })), h('b', {}, ride ? num(x.speed * 3.6, 1) : pace(1000 / x.speed)), h('span', {}, x.power ? num(x.power) + ' W' : ''), h('span', {}, x.hr ? num(x.hr) + ' bpm' : ''), h('span', {}, x.up != null ? `↑ ${num(x.up)} m` : ''))))))));
}

function compare(data, a) {
  const list = S.similar(data.activities, a);
  if (list.length < 2) return null;
  const ride = a.sport === 'ride', rate = x => ride && (x.np || x.avg_power) ? num(x.np || x.avg_power) + ' W' : x.pace ? ride ? num(3600 / x.pace, 1) + ' km/h' : pace(x.pace) : clock(x.duration);
  const rank = a.ef && list.every(x => x.ef) ? list.filter(x => x.ef > a.ef).length + 1 : null;
  const row = x => [h('a', { href: '#einheit/' + x.id }, day(x.date)), x.name || SPORT[x.sport][0], x.distance ? num(x.distance / 1000, 1) + ' km' : clock(x.duration), rate(x), num(x.avg_hr), num(x.ef, 2)];
  return panel('Vergleichbare Einheiten', `Gleiche Sportart, ähnliche ${a.distance ? 'Distanz' : 'Dauer'}${rank ? `. Bei der Effizienz Platz ${rank} von ${list.length + 1}` : ''}.`, h('div', { class: 'scroll' }, makeTable({ head: ['Datum', 'Einheit', 'Umfang', ride ? 'Leistung' : a.pace ? 'Pace' : 'Dauer', 'Puls', ...(a.ef ? ['Effizienz'] : [])], rows: [['Diese', ...row(a).slice(1)], ...list.slice().reverse().map(row)].map(r => a.ef ? r : r.slice(0, 5)) })));
}

import test from 'node:test';
import assert from 'node:assert/strict';
import * as I from '../app/static/insight.js';
import { addDays } from '../app/static/stats.js';

const near = (a, b, d = 1e-6) => assert.ok(Math.abs(a - b) < d, `${a} statt ${b}`);
let seed = 1; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647, noise = () => rnd() + rnd() + rnd() - 1.5;
const world = (n, effect) => { const d = Array.from({ length: n }, (_, i) => ({ date: addDays('2025-01-01', i), load: 100 * rnd(), sleep_h: 7 + noise(), atl: 50 })); d.forEach((r, i) => { r.hrv = 50 + (i ? effect * (r.sleep_h - 7) - effect * .02 * (d[i - 1].load - 50) : 0) + noise(); }); return d; };

test('Regression findet bekannte Koeffizienten', () => {
  const X = Array.from({ length: 40 }, () => [rnd(), rnd()]), m = I.regress(X, X.map(([a, b]) => 2 + 3 * a - 4 * b));
  [2, 3, -4].forEach((v, i) => near(m.b[i], v)); near(m.say([1, 1]), 1);
  assert.equal(I.regress(X.map(([a]) => [a, a]), X.map(() => 1)), null);
});
test('Vorhersage erkennt echten Einfluss und schlägt den Durchschnitt', () => {
  const m = I.morningModel(world(300, 5), 'hrv');
  near(m.sleep.per, 5, .3); near(m.load.per, -.1, .02);
  assert.ok(m.sleep.clear && m.load.clear && m.skill > .5);
  assert.ok(m.predict(0, 9) > m.predict(100, 5));
});
test('Vorhersage behauptet nichts, wo nichts ist', () => {
  let clear = 0; for (let k = 0; k < 40; k++) { const m = I.morningModel(world(200, 0), 'hrv'); clear += m.sleep.clear + m.load.clear; assert.ok(m.skill < .2); }
  assert.ok(clear <= 5, `${clear} Fehlalarme von 80`);
  assert.equal(I.morningModel(world(60, 5), 'hrv'), null);
});
test('Zusammenhang: klar bei Effekt, selten Fehlalarm bei ähnlichen Nachbartagen', () => {
  assert.ok(I.matrix(world(300, 5), []).find(c => c.factor === 'sleep' && c.target === 'hrv').clear);
  let hits = 0; const walk = () => { let v = 0; return Array.from({ length: 200 }, () => v = .8 * v + noise()); };
  for (let k = 0; k < 200; k++) { const a = walk(), b = walk(); hits += I.relation(a.map((x, i) => ({ x, y: b[i] }))).clear; }
  assert.ok(hits <= 4, `${hits} Fehlalarme von 200`);
  assert.equal(I.relation([{ x: 1, y: 1 }]), null);
});
test('Zeiträume des Rückblicks', () => {
  const w = d => { const p = I.period('week', d); return [p.from, p.to]; };
  assert.deepEqual(w('2026-12-27'), ['2026-12-21', '2026-12-27']); assert.deepEqual(w('2026-12-26'), ['2026-12-14', '2026-12-20']);
  const m = I.period('month', '2026-03-10'); assert.deepEqual([m.title, m.from, m.to, ...m.before], ['Dein Februar', '2026-02-01', '2026-02-28', '2026-01-01', '2026-01-28']);
  const j = I.period('month', '2026-01-05'); assert.deepEqual([j.title, j.from, j.to, j.than], ['Dein Dezember', '2025-12-01', '2025-12-31', 'im November']);
  const y = I.period('year', '2026-12-27'); assert.deepEqual([y.from, y.to, ...y.before], ['2026-01-01', '2026-12-27', '2025-01-01', '2025-12-27']);
  assert.equal(I.period('year', '2027-01-10').title, 'Dein Jahr 2026');
});
test('Rückblick zählt Serie, Umfang und Vergleich', () => {
  const a = (date, duration, distance = 1000) => ({ date, duration, distance, load: duration / 60, sport: 'run' }), days = Array.from({ length: 7 }, (_, i) => ({ date: addDays('2026-12-21', i), ctl: 50 + i, score: 40 + i, sleep_h: 7 }));
  const data = { first: '2026-01-01', days, activities: [a('2026-12-21', 60), a('2026-12-22', 60), a('2026-12-22', 120, 5000), a('2026-12-24', 60)], years: [['2026-12-01', 'run', 400, 0, 0], ['2026-10-01', 'run', 999, 0, 0]] };
  const r = I.recap(data, I.period('week', '2026-12-27'));
  assert.deepEqual([r.sec, r.active, r.streak, r.before, r.hardest.duration, r.bestDay.score, r.worstDay.score], [300, 3, 2, 100, 120, 46, 40]);
  assert.equal(I.recap({ ...data, first: '2026-12-10' }, I.period('week', '2026-12-27')).before, null);
});
test('Rennen gegen sich selbst', () => {
  const line = v => I.track({ t: [0, 10, 20], dist: [null, 5, 5].map((_, i) => i * 10 * v) }), g = I.gap(line(5), line(4), 4);
  near(g[0].v, 0); near(g.at(-1).x, 80); near(g.at(-1).v, 20 - 16);
  assert.deepEqual(I.track({ t: [5, 6, 7, 8], dist: [3, null, 2, 9] }), { t: [0, 1, 2, 3], dist: [0, 0, 0, 6] });
  assert.equal(I.track({ t: [0] }), null);
});
test('Wochentage beginnen am Montag', () => {
  const w = I.weekdays([{ date: '2026-12-21', load: 3 }, { date: '2026-12-27', load: 9 }], 'load');
  assert.equal(w[0].mean, 3); assert.equal(w[6].mean, 9); assert.equal(w[2].mean, null);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../app/static/stats.js';

const near = (a, b, d = 1e-6) => assert.ok(Math.abs(a - b) < d, `${a} statt ${b}`);
const days = Array.from({ length: 60 }, (_, i) => ({ date: S.addDays('2026-01-01', i), load: 50, ctl: 50, atl: 50 }));

test('Woche beginnt am Montag', () => {
  assert.equal(S.monday('2026-12-27'), '2026-12-21');
  assert.equal(S.monday('2026-12-21'), '2026-12-21');
  assert.equal(S.addDays('2026-03-28', 2), '2026-03-30');
});
test('Vorschau: gleiche Last hält alles gleich, Pause macht frisch', () => {
  const same = S.forecast(days, Array(14).fill(50));
  near(same.at(-1).ctl, 50); near(same.at(-1).acwr, 1); near(same.at(-1).form, 0);
  const rest = S.forecast(days, [0, 0]);
  near(rest[0].form, 0); near(rest[1].form, 50 * (41 / 42) - 50 * (6 / 7));
  assert.equal(rest[0].date, '2026-03-02');
});
test('Vorlagen folgen dem Wochenmuster', () => {
  assert.deepEqual(S.presetPlan(days, 'keep', 3), [50, 50, 50]);
  assert.deepEqual(S.presetPlan(days, 'rest', 2), [0, 0]);
});
test('Wochen und Zonen', () => {
  const act = (date, extra) => ({ date, sport: 'run', load: 60, duration: 3600, distance: 10000, zones: [.5, .3, .1, .1, 0], ...extra });
  const w = S.weeks([act('2026-12-20'), act('2026-12-21'), act('2026-12-27')], '2026-12-16', '2026-12-27');
  assert.deepEqual(w.map(x => x.sports.run.km), [10, 20]);
  near(w[1].zones[0], 1.6);
  const share = S.zoneShare([act('2026-12-20'), act('2026-12-20', { zones: null })]);
  near(share[0], .8); near(share[2], .1);
  assert.equal(S.zoneShare([]), null);
});
test('Zielzeit: Distanz der Schwellenstunde dauert eine Stunde', () => {
  near(S.raceTime(270, 3600 / 270), 3600);
  assert.ok(S.raceTime(270, 5) / 5 < 270 && S.raceTime(270, 42.195) / 42.195 > 270);
});
test('Glättung überspringt Lücken', () => {
  const s = S.smooth([{ date: 'a', x: 1 }, { date: 'b', x: null }, { date: 'c', x: 2 }, { date: 'd', x: 3 }], 'x');
  assert.deepEqual(s.map(p => p.v), [null, null, null, 2]);
});
test('Zielzeit und nötige Pace sind Umkehrungen', () => {
  near(S.neededPace(S.raceTime(270, 42.195), 42.195), 270);
});
test('Phasen decken die Zeit bis zum Rennen lückenlos ab', () => {
  const p = S.phases('2026-01-01', '2026-07-01', 21);
  assert.deepEqual(p.map(x => x.name), ['Grundlage', 'Aufbau', 'Wettkampfphase', 'Tapering']);
  assert.equal(p[0].from, '2026-01-01'); assert.equal(p.at(-1).to, '2026-07-01');
  p.slice(1).forEach((x, i) => assert.equal(x.from, p[i].to));
  assert.deepEqual(S.phases('2026-01-01', '2026-01-08'), [{ name: 'Tapering', from: '2026-01-01', to: '2026-01-08' }]);
});
test('Zielplan trifft die Fitness, bleibt vernünftig und endet frisch', () => {
  const race = S.addDays(days.at(-1).date, 120), p = S.goalPlan(days, race, 60);
  assert.equal(p.loads.length, 119);
  assert.ok(p.reached); assert.ok(Math.abs(p.peak - 60) < 2.5, `Spitze ${p.peak}`);
  assert.ok(p.rows.at(-1).ctl - p.rows.at(-1).atl > 5);
  assert.ok(Math.max(...p.rows.map(r => r.acwr)) < 1.4);
  assert.equal(S.goalPlan(days, race, 200).reached, false);
  assert.equal(S.goalPlan(days, S.addDays(days.at(-1).date, 1), 60), null);
});
test('Abschnitt, Splits und Zonen aus Verläufen', () => {
  const n = 101, st = { t: Array.from({ length: n }, (_, i) => i * 10), dist: Array.from({ length: n }, (_, i) => i * 30), hr: Array.from({ length: n }, (_, i) => i < 50 ? 120 : 170), elevation: Array.from({ length: n }, (_, i) => i < 50 ? 100 + i : 150 - .5 * (i % 2)) };
  const c = S.section(st);
  near(c.sec, 1000); near(c.dist, 3000); near(c.speed, 3); near(c.up, 50, 2.1); assert.equal(c.power, null);
  const sp = S.splits(st, 1000);
  assert.equal(sp.length, 3); near(sp.reduce((a, x) => a + x.dist, 0), 3000);
  assert.deepEqual(S.hrZones(st, 200), [0, 500, 0, 500, 0]);
});
test('Vergleichbare Einheiten: nur frühere, gleiche Sportart, ähnliche Länge', () => {
  const a = (start, distance, sport = 'run') => ({ start, distance, sport, duration: 1 }), me = a('3', 10000);
  assert.deepEqual(S.similar([a('1', 10500), a('1', 14000), a('2', 10000, 'ride'), me, a('4', 10000)], me).map(x => x.start), ['1']);
});
test('Beschriftungen rücken auseinander und bleiben im Rahmen', () => {
  assert.deepEqual(S.spread([92, 8, 50], 26, 8, 92), [92, 8, 50]);
  assert.deepEqual(S.spread([8, 90, 92], 26, 8, 92), [8, 66, 92]);
});

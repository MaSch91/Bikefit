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

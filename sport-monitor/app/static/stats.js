// Rechnen ohne DOM: Wochen, Zeiträume und Vorschau. Getestet in tests/stats.test.mjs.
export const num = iso => Date.parse(iso + 'T00:00Z') / 864e5;
export const iso = n => new Date(n * 864e5).toISOString().slice(0, 10);
export const addDays = (d, n) => iso(num(d) + n);
export const monday = d => { const n = num(d); return iso(n - (n + 3) % 7); };
export const mean = list => { const l = list.filter(v => v != null); return l.length ? l.reduce((a, b) => a + b, 0) / l.length : null; };
export const sum = (list, key) => list.reduce((a, b) => a + (b[key] || 0), 0);
export const within = (list, from, to) => list.filter(r => r.date >= from && r.date <= to);
export function median(list) {
  const l = list.filter(v => v != null).sort((a, b) => a - b), m = l.length >> 1;
  return l.length ? (l.length % 2 ? l[m] : (l[m - 1] + l[m]) / 2) : null;
}

/** Gleitender 7-Tage-Schnitt eines Tageswerts, erst ab drei Messungen. */
export function smooth(days, key, n = 7, min = 3) {
  return days.map((r, i) => {
    const w = days.slice(Math.max(0, i - n + 1), i + 1).map(x => x[key]).filter(v => v != null);
    return { d: r.date, v: w.length >= min ? mean(w) : null };
  });
}

/** Wochen ab Montag mit Last, Stunden und Kilometern je Sportart. */
export function weeks(acts, from, to) {
  const out = new Map();
  for (let d = monday(from); d <= to; d = addDays(d, 7)) out.set(d, { date: d, sports: {}, zones: [0, 0, 0], muscles: {}, volume: 0 });
  for (const a of acts) {
    const w = out.get(monday(a.date));
    if (!w) continue;
    const c = w.sports[a.sport] ??= { load: 0, hours: 0, km: 0, count: 0 };
    c.load += a.load; c.hours += a.duration / 3600; c.km += (a.distance || 0) / 1000; c.count++;
    three(a.zones)?.forEach((z, i) => { w.zones[i] += z * a.duration / 3600; });
    for (const l of a.lifts || []) { w.muscles[l.muscle] = (w.muscles[l.muscle] || 0) + l.sets; w.volume += l.volume; }
  }
  return [...out.values()];
}

/** Fünf Pulszonen zu locker, mittel und hart. */
export const three = z => z && z.length === 5 ? [z[0] + z[1], z[2], z[3] + z[4]] : null;
export function zoneShare(acts) {
  const t = [0, 0, 0];
  for (const a of acts) three(a.zones)?.forEach((z, i) => { t[i] += z * a.duration; });
  const all = t[0] + t[1] + t[2];
  return all ? t.map(v => v / all) : null;
}

export function bestCurve(acts) {
  const best = {};
  for (const a of acts) for (const [s, w] of Object.entries(a.curve || {})) if (w > (best[s]?.w || 0)) best[s] = { w, date: a.date, name: a.name };
  return best;
}

/** Schreibt Fitness, Ermüdung und Form mit geplanten Tageslasten fort. Gleiche Formel wie metrics.py. */
export function forecast(days, plan) {
  const last = days.at(-1), hist = days.map(r => r.load);
  let { ctl, atl } = last;
  return plan.map((load, i) => {
    const form = ctl - atl;
    ctl += (load - ctl) / 42; atl += (load - atl) / 7; hist.push(load);
    const s = n => hist.slice(-n).reduce((a, b) => a + b, 0), month = s(28) / 4;
    return { date: addDays(last.date, i + 1), load, ctl, atl, form, acwr: hist.length >= 28 && month ? s(7) / month : null };
  });
}

/** Wochenmuster der letzten vier Wochen, je Wochentag gemittelt und skaliert. */
export function presetPlan(days, kind, n = 14) {
  const recent = days.slice(-28), last = num(days.at(-1).date);
  return Array.from({ length: n }, (_, i) => {
    const wd = (last + 1 + i) % 7, base = mean(recent.filter(r => num(r.date) % 7 === wd).map(r => r.load)) || 0;
    const f = { rest: 0, keep: 1, build: 1.15, easy: .55, taper: i < 7 ? .6 : i < 12 ? .4 : .15 }[kind];
    return Math.round(base * f / 5) * 5;
  });
}

/** Zielzeit nach Riegel. Die Schwellenpace gilt als Tempo für eine Stunde. */
export const raceTime = (pace, km) => 3600 * (km / (3600 / pace)) ** 1.06;

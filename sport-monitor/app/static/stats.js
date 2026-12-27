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

/** Umkehrung davon: welche Schwellenpace eine Zielzeit verlangt. */
export const neededPace = (sec, km) => 3600 / km * (sec / 3600) ** (1 / 1.06);

/** Trainingsphasen rückwärts vom Renntag: Tapering, Wettkampfphase, Aufbau, davor Grundlage. */
export function phases(today, race, taperDays = 14) {
  const out = []; let end = race;
  for (const [name, len] of [['Tapering', taperDays], ['Wettkampfphase', 42], ['Aufbau', 56], ['Grundlage', Infinity]]) {
    if (end <= today) break;
    const from = len === Infinity ? today : addDays(end, -len);
    out.unshift({ name, from: from < today ? today : from, to: end }); end = from;
  }
  return out;
}

/** Tageslasten bis zum Vortag des Rennens: linear steigend, jede vierte Woche leichter, am Ende Tapering.
    Gesucht wird die Steigerung, mit der die Fitness zu Beginn des Taperings das Ziel erreicht. */
export function goalPlan(days, race, target, taperDays = 14) {
  const last = days.at(-1), n = num(race) - num(last.date) - 1, build = Math.max(0, n - taperDays);
  if (n < 1) return null;
  const recent = days.slice(-28), all = mean(recent.map(r => r.load)) || 0;
  const shape = Array.from({ length: 7 }, (_, wd) => all ? mean(recent.filter(r => num(r.date) % 7 === wd).map(r => r.load)) / all : 1);
  const aim = target || last.ctl * (1 + Math.min(.25, .012 * build / 7));
  const make = g => Array.from({ length: n }, (_, i) => {
    const wd = (num(last.date) + 1 + i) % 7, left = n - i, w = Math.floor(i / 7);
    const f = i >= build ? (1 + g * build / 7) * (left <= 7 ? .4 : left <= 14 ? .65 : .85) : (1 + g * (w + 1)) * (w % 4 === 3 ? .7 : 1.1);
    return Math.max(0, last.ctl * shape[wd] * f);
  });
  let lo = -.05, hi = .05;
  const peak = g => forecast(days, make(g).slice(0, build || 1)).at(-1).ctl;
  for (let k = 0; k < 24; k++) { const m = (lo + hi) / 2; if (peak(m) < aim) lo = m; else hi = m; }
  const loads = make((lo + hi) / 2).map(Math.round), rows = forecast(days, loads);
  return { loads, rows, aim, peak: Math.max(...rows.map(r => r.ctl)), reached: build > 0 && peak((lo + hi) / 2) >= aim - 1 };
}

/** Kennzahlen eines Abschnitts [i, j] aus den Verläufen einer Einheit. */
export function section(st, i = 0, j = st.t.length - 1) {
  const avg = k => st[k] ? mean(st[k].slice(i, j + 1)) : null, sec = st.t[j] - st.t[i];
  const at = k => st.dist?.slice(i, j + 1).filter(v => v != null).at(k), dist = st.dist ? at(-1) - at(0) : null;
  let up = 0, low = null;
  // Kleine Zacken sind Messrauschen, gezählt wird erst ab zwei Metern Anstieg.
  for (const v of st.elevation?.slice(i, j + 1) || []) { if (v == null) continue; if (low == null || v < low) low = v; else if (v - low >= 2) { up += v - low; low = v; } }
  return { sec, dist, hr: avg('hr'), power: avg('power'), cadence: avg('cadence'), up: st.elevation ? up : null, speed: dist && sec ? dist / sec : null };
}

/** Abschnitte gleicher Länge, der letzte darf kürzer sein. */
export function splits(st, meters) {
  if (!st.dist) return [];
  const out = []; let i = 0;
  const first = st.dist.find(v => v != null) ?? 0;
  st.dist.forEach((v, k) => { if (v != null && v - first >= meters * (out.length + 1)) { out.push({ ...section(st, i, k), from: i, to: k }); i = k; } });
  const end = st.t.length - 1, rest = section(st, i, end);
  if (rest.dist > meters * .2) out.push({ ...rest, from: i, to: end });
  return out;
}

/** Sekunden je Pulszone (unter 60, 70, 80, 90 % und darüber). */
export function hrZones(st, max, i = 0, j = st.t.length - 1) {
  const out = [0, 0, 0, 0, 0];
  for (let k = i; k < j; k++) { const v = st.hr?.[k]; if (v != null) out[[.6, .7, .8, .9].filter(f => v >= max * f).length] += st.t[k + 1] - st.t[k]; }
  return out;
}

/** Frühere Einheiten derselben Sportart mit ähnlicher Distanz (oder Dauer). */
export function similar(acts, a, n = 8) {
  const size = x => a.distance ? x.distance : x.duration;
  return acts.filter(x => x.sport === a.sport && x.start < a.start && size(x) && Math.abs(size(x) / size(a) - 1) <= .15).slice(-n);
}

/** Schiebt Positionen auseinander, bis sie mindestens gap Abstand haben. Die Reihenfolge bleibt. */
export function spread(list, gap, lo, hi) {
  const order = list.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]), out = [...list];
  order.forEach(([v, i], k) => { out[i] = k ? Math.max(v, out[order[k - 1][1]] + gap) : v; });
  let max = hi;
  for (const [, i] of order.slice().reverse()) { out[i] = Math.max(lo, Math.min(out[i], max)); max = out[i] - gap; }
  return out;
}

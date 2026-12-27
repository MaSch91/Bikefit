// Rechenlogik für Muster, Vorhersage, Rückblick und das Rennen gegen sich selbst. Ohne DOM, damit testbar.
import { num, addDays, monday, mean, sum, within, iso } from './stats.js';

const sd = l => { const m = mean(l); return Math.sqrt(l.reduce((a, v) => a + (v - m) ** 2, 0) / (l.length - 1)); };
export const quantile = (list, q) => { const l = [...list].sort((a, b) => a - b), p = (l.length - 1) * q, i = Math.floor(p); return l[i] + (l[Math.min(i + 1, l.length - 1)] - l[i]) * (p - i); };

/** Korrelation mit Prüfgröße. Aufeinanderfolgende Tage ähneln sich, deshalb zählt nur die wirksame Anzahl. */
export function relation(pairs) {
  const n = pairs.length;
  if (n < 30) return null;
  const xs = pairs.map(p => p.x), ys = pairs.map(p => p.y), mx = mean(xs), my = mean(ys), sx = sd(xs), sy = sd(ys);
  if (!sx || !sy) return null;
  const cov = (a, ma, b, mb, lag = 0) => { let t = 0; for (let i = lag; i < n; i++) t += (a[i] - ma) * (b[i - lag] - mb); return t / (n - 1); };
  const r = cov(xs, mx, ys, my) / (sx * sy), auto = Math.max(0, cov(xs, mx, xs, mx, 1) / sx ** 2) * Math.max(0, cov(ys, my, ys, my, 1) / sy ** 2);
  const eff = Math.max(4, n * (1 - auto) / (1 + auto)), t = r * Math.sqrt((eff - 2) / Math.max(1e-9, 1 - r * r));
  // Bei rund 40 geprüften Paaren wären mit der üblichen Schwelle 2 schon zwei Zufallstreffer zu erwarten.
  return { r, n, t, clear: Math.abs(t) >= 3.2 };
}

// Einfluss: Name, Wert am Tag i der Zielgröße. Alles liegt zeitlich vor dem Ziel.
export const FACTORS = {
  sleep: ['Schlafdauer', (d, i) => d[i].sleep_h], deep: ['Tiefschlaf', (d, i) => d[i].sleep_deep_h], rem: ['REM-Schlaf', (d, i) => d[i].sleep_rem_h], bed: ['Einschlafzeit', (d, i) => d[i].bedtime],
  load: ['Last am Vortag', (d, i) => d[i - 1].load], atl: ['Ermüdung (7 Tage)', (d, i) => d[i - 1].atl], stress: ['Stress am Vortag', (d, i) => d[i - 1].stress], steps: ['Schritte am Vortag', (d, i) => d[i - 1].steps],
};
export const TARGETS = { hrv: 'HRV', rhr: 'Ruhepuls', stress: 'Stress am Tag', run: 'Effizienz Laufen', ride: 'Effizienz Rad' };

/** Alle Paare aus Einfluss und Ziel der letzten n Tage. */
export function matrix(days, acts, n = 365) {
  const d = days.slice(-n - 1), easy = { run: new Map(), ride: new Map() };
  // Nur lockere Einheiten: Bei harten hängt die Effizienz vor allem an der Intensität.
  for (const a of acts) if (easy[a.sport] && a.ef && a.factor && a.factor < .86) easy[a.sport].set(a.date, a.ef);
  const goal = (k, i) => easy[k] ? easy[k].get(d[i].date) : d[i][k], out = [];
  for (const f of Object.keys(FACTORS)) for (const k of Object.keys(TARGETS)) {
    const points = [];
    for (let i = 1; i < d.length; i++) { const x = FACTORS[f][1](d, i), y = goal(k, i); if (x != null && y != null) points.push({ x, y, d: d[i].date }); }
    out.push({ factor: f, target: k, points, ...(relation(points) || { r: null, n: points.length, t: 0, clear: false }) });
  }
  return out;
}

function solve(A, B) {
  const n = A.length, M = A.map((r, i) => [...r, ...B[i]]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-9) return null;
    [M[c], M[p]] = [M[p], M[c]];
    const v = M[c][c]; M[c] = M[c].map(x => x / v);
    for (let r = 0; r < n; r++) if (r !== c && M[r][c]) { const k = M[r][c]; M[r] = M[r].map((x, i) => x - k * M[c][i]); }
  }
  return M.map(r => r.slice(n));
}
/** Lineare Regression mit Prüfgröße je Koeffizient. */
export function regress(X, y) {
  const p = X[0].length + 1, R = X.map(r => [1, ...r]), A = Array.from({ length: p }, (_, i) => Array.from({ length: p }, (_, j) => R.reduce((a, r) => a + r[i] * r[j], 0)));
  const inv = solve(A, A.map((_, i) => A.map((_, j) => +(i === j))));
  if (!inv) return null;
  const xy = Array.from({ length: p }, (_, i) => R.reduce((a, r, k) => a + r[i] * y[k], 0)), b = inv.map(r => r.reduce((a, v, i) => a + v * xy[i], 0));
  const say = r => b[0] + r.reduce((a, v, i) => a + v * b[i + 1], 0), rss = X.reduce((a, r, k) => a + (y[k] - say(r)) ** 2, 0), s2 = rss / Math.max(1, X.length - p);
  return { b, t: b.map((v, i) => v / Math.sqrt(Math.max(1e-12, s2 * inv[i][i]))), say };
}

/** Sagt einen Morgenwert aus Last, Schlaf und dem eigenen Verlauf voraus.
    Geprüft wird an den jüngsten 25 % der Tage, die das Modell beim Prüfen nicht kennt. */
export function morningModel(days, key) {
  const d = days.slice(-366), X = [], y = [], usual = [];
  const base = i => { const l = d.slice(Math.max(0, i - 27), i + 1).map(r => r[key]).filter(v => v != null); return l.length >= 14 ? mean(l) : null; };
  for (let i = 0; i < d.length - 1; i++) { const b = base(i), x = [d[i].load, d[i + 1].sleep_h, d[i][key], b]; if (x.every(v => v != null) && d[i + 1][key] != null) { X.push(x); y.push(d[i + 1][key]); usual.push(b); } }
  if (X.length < 80) return null;
  const cut = Math.floor(X.length * .75), trial = regress(X.slice(0, cut), y.slice(0, cut)), all = regress(X, y), last = d.length - 1, now = base(last), own = d[last][key];
  if (!trial || !all || now == null) return null;
  const miss = y.slice(cut).map((v, i) => v - trial.say(X[cut + i])), abs = l => mean(l.map(Math.abs)), plain = y.slice(cut).map((v, i) => v - usual[cut + i]);
  const half = quantile(miss.map(Math.abs), .68);
  return { n: X.length, skill: 1 - abs(miss) / abs(plain), half, load: { per: all.b[1], clear: Math.abs(all.t[1]) >= 2.6 }, sleep: { per: all.b[2], clear: Math.abs(all.t[2]) >= 2.6 }, predict: (load, sleep) => all.say([load, sleep, own ?? now, now]) };
}

/** Mittelwert und Streuung je Wochentag, Montag zuerst. */
export function weekdays(days, key, n = 182) {
  const by = Array.from({ length: 7 }, () => []);
  for (const r of days.slice(-n)) if (r[key] != null) by[(num(r.date) + 3) % 7].push({ d: r.date, v: r[key] });
  return by.map(points => ({ points, mean: mean(points.map(p => p.v)) }));
}

const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
/** Welcher Zeitraum im Rückblick steht: möglichst ein abgeschlossener. */
export function period(kind, today) {
  const y = +today.slice(0, 4), m = +today.slice(5, 7) - 1;
  if (kind === 'week') { const full = addDays(today, 1), mon = monday(full) === full ? monday(today) : addDays(monday(today), -7); return { title: 'Deine Woche', from: mon, to: addDays(mon, 6), before: [addDays(mon, -28), addDays(mon, -1)], parts: 4, than: 'im Schnitt der vier Wochen davor' }; }
  const first = (a, b) => iso(Date.UTC(a, b, 1) / 864e5);
  if (kind === 'month') { const k = +today.slice(8) >= 25 ? m : m - 1, from = first(y, k), end = addDays(first(y, k + 1), -1), to = end > today ? today : end, len = num(to) - num(from), prev = first(y, k - 1), stop = addDays(prev, len); return { title: `Dein ${MONTHS[(k + 12) % 12]}`, from, to, before: [prev, stop < from ? stop : addDays(from, -1)], parts: 1, than: `im ${MONTHS[(k + 11) % 12]}` }; }
  const year = m < 2 ? y - 1 : y, to = year < y ? `${year}-12-31` : today;
  return { title: `Dein Jahr ${year}`, from: `${year}-01-01`, to, before: [`${year - 1}-01-01`, addDays(`${year - 1}-01-01`, num(to) - num(`${year}-01-01`))], parts: 1, than: `${year - 1} bis zum gleichen Tag` };
}

/** Alles, was der Rückblick erzählt. Fehlt etwas, bleibt das Feld null. */
export function recap(data, p) {
  const acts = within(data.activities, p.from, p.to), days = within(data.days, p.from, p.to), sec = sum(acts, 'duration');
  const old = data.years.filter(a => a[0] >= p.before[0] && a[0] <= p.before[1]), known = data.first <= p.before[0] && old.length > 0;
  const sports = {}; for (const a of acts) { const s = sports[a.sport] ??= { sec: 0, km: 0, n: 0 }; s.sec += a.duration; s.km += (a.distance || 0) / 1000; s.n++; }
  const top = (list, f) => list.reduce((m, r) => f(r) != null && (!m || f(r) > f(m)) ? r : m, null), nights = days.filter(r => r.sleep_h != null);
  const active = new Set(acts.map(a => a.date)); let run = 0, streak = 0;
  for (const r of days) { run = active.has(r.date) ? run + 1 : 0; streak = Math.max(streak, run); }
  return { acts, days, sec, km: sum(acts, 'distance') / 1000, up: sum(acts, 'elevation'), sports, active: active.size, streak, before: known ? old.reduce((a, b) => a + b[2], 0) / p.parts : null,
    hardest: top(acts, a => a.load), longest: top(acts, a => a.distance), bestDay: top(days, r => r.score), worstDay: top(days, r => r.score == null ? null : -r.score), sleep: nights.length ? mean(nights.map(r => r.sleep_h)) : null, nights: nights.length,
    fitness: days.length > 1 ? [days[0].ctl, days.at(-1).ctl] : null };
}

/** Wert von ys an der Stelle x, zwischen den Stützstellen linear. */
export function at(xs, ys, x) {
  if (x <= xs[0]) return ys[0];
  if (x >= xs.at(-1)) return ys.at(-1);
  let a = 0, b = xs.length - 1; while (b - a > 1) { const m = (a + b) >> 1; if (xs[m] <= x) a = m; else b = m; }
  return xs[b] === xs[a] ? ys[b] : ys[a] + (ys[b] - ys[a]) * (x - xs[a]) / (xs[b] - xs[a]);
}
/** Lückenlose Distanz ab null, nie rückläufig. */
export function track(st) {
  const first = st.dist?.find(v => v != null);
  if (first == null) return null;
  let last = 0; return { t: st.t.map(v => v - st.t[0]), dist: st.dist.map(v => last = v == null ? last : Math.max(last, v - first)) };
}
/** Vorsprung vor der früheren Einheit in Sekunden je Distanz. Positiv heißt schneller. */
export function gap(me, ghost, n = 200) {
  const end = Math.min(me.dist.at(-1), ghost.dist.at(-1));
  return Array.from({ length: n + 1 }, (_, i) => { const x = end * i / n; return { x, v: at(ghost.dist, ghost.t, x) - at(me.dist, me.t, x) }; });
}

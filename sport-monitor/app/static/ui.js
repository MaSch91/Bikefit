// Gemeinsame Bausteine der Ansichten: Formate, Formulare, Kacheln, Serveraufrufe.
import { h, num } from './charts.js';

export const SPORT = {
  ride: ['Rad', 'var(--s1)', 'Radfahren'], run: ['Laufen', 'var(--s2)', 'Laufen'], swim: ['Schwimmen', 'var(--s3)', 'Schwimmen'],
  strength: ['Kraft', 'var(--s4)', 'Kraft'], other: ['Sonstiges', 'var(--rest)', 'Sonstiges'],
};
export const COLORS = Object.fromEntries(Object.entries(SPORT).map(([k, v]) => [k, v[1]]));
export const clock = sec => { const m = Math.round(sec / 60); return m < 60 ? `${m} min` : `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')} h`; };
export const pace = sec => { if (sec == null) return '–'; const r = Math.round(sec), H = Math.floor(r / 3600), m = Math.floor(r / 60) % 60, x = String(r % 60).padStart(2, '0'); return H ? `${H}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`; };
export const hours = v => v == null ? '–' : clock(v * 3600);
export const time = v => { const m = Math.round((((v % 24) + 24) % 24) * 60) % 1440; return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`; };
time.steps = [1, 2, 3, 4, 6];
export const signed = (v, d = 0) => v == null ? '–' : (v > 0 && num(v, d) !== num(0, d) ? '+' : '') + num(v, d);
/** Liest H:MM:SS oder MM:SS als Sekunden. */
export const parseTime = t => { const m = /^\s*(?:(\d{1,3}):)?(\d{1,2}):(\d{2})\s*$/.exec(t); return m && +m[2] < 60 && +m[3] < 60 ? (+m[1] || 0) * 3600 + +m[2] * 60 + +m[3] : null; };
export const parsePace = t => { const m = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(t); return m ? +m[1] * 60 + +m[2] : null; };
let onLogout = () => {};
export const whenLoggedOut = fn => { onLogout = fn; };
export async function api(path, opt = {}) {
  const init = { method: opt.method || (opt.json ? 'POST' : 'GET'), headers: {} };
  if (opt.json) { init.body = JSON.stringify(opt.json); init.headers['Content-Type'] = 'application/json'; }
  if (opt.body) init.body = opt.body;
  let res;
  try { res = await fetch('/api/' + path, init); } catch { throw new Error('Keine Verbindung zum Server.'); }
  const out = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== 'login') { onLogout(); throw new Error('Bitte anmelden.'); }
  if (!res.ok) throw new Error(typeof out.detail === 'string' ? out.detail : 'Bitte die Eingaben prüfen.');
  return out;
}
export function form(fields, label, submit) {
  const err = h('p', { class: 'err', role: 'alert' }), btn = h('button', { class: 'main' }, label);
  return h('form', { async onsubmit(e) {
    e.preventDefault(); btn.disabled = true; err.textContent = '';
    try { await submit(Object.fromEntries(new FormData(e.target))); } catch (x) { err.textContent = x.message; }
    btn.disabled = false;
  } }, fields, err, h('div', {}, btn));
}
export const field = (label, name, props = {}) => h('label', {}, label, h('input', { name, ...props }));
export function action(label, run, cls) {
  const b = h('button', { class: cls, type: 'button', async onclick() { b.disabled = true; try { await run(); } catch (e) { alert(e.message); } b.disabled = false; } }, label);
  return b;
}
export const tile = (label, value, unit, sub, extra) => h('div', { class: 'tile' }, h('p', { class: 'label' }, label), h('p', { class: 'v' }, value, unit && value !== '–' && h('small', {}, ' ' + unit)), extra, sub && h('p', { class: 'sub' }, sub));
export const formText = v => v < -30 ? 'Stark ermüdet' : v < -10 ? 'Im Aufbau' : v <= 5 ? 'Ausgeglichen' : v <= 25 ? 'Frisch' : 'Sehr frisch, Fitness sinkt';
export const acwrText = v => v == null ? 'Ab 28 Tagen Verlauf' : v > 1.5 ? 'Stark erhöht' : v > 1.3 ? 'Erhöht' : v < .8 ? 'Niedrig' : 'Ausgewogen';
export const zoneBar = share => h('div', { class: 'zones' }, share.map((v, i) => h('i', { style: `flex:${v};background:var(--z${i + 1})` })));


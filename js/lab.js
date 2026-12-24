// lab.js: builds the list of changes worth trying, and measures each one off screen.
import { buildNetwork } from './network.js';
import { Sim, DT } from './sim.js';
import { t } from './i18n.js';

const WARM = 180, RUN = 480, SEEDS = [11, 42, 73, 104, 135];
const dirs = ['eastbound', 'south-eastbound', 'southbound', 'south-westbound', 'westbound', 'north-westbound', 'northbound', 'north-eastbound'];
export function heading(e) { const a = e.line.at(e.s0), b = e.line.at(e.s1); return dirs[(Math.round(Math.atan2(b.y - a.y, b.x - a.x) / (Math.PI / 4)) + 8) % 8]; }
const named = e => e.link && !e.name ? '' : e.ref || e.name;
const seek = (e, side) => { let q = [e]; const seen = new Set(q); for (let i = 0; i < 8 && q.length; i++) { const nx = []; for (const k of q) for (const n of k[side]) if (!seen.has(n)) { seen.add(n); if (named(n)) return named(n); nx.push(n); } q = nx; } return ''; };
// unnamed links are described by what they join
export function roadName(e) {
  if (named(e)) return named(e); if (e.ring) return t('Roundabout'); const a = seek(e, 'inn'), b = seek(e, 'out');
  return a && b && a !== b ? t('{a} to {b} link', { a, b }) : a || b ? t('{a} slip road', { a: a || b }) : e.link || e.rank >= 6 ? t('Slip road') : t('Side road');
}
// tell apart two stretches of the same road
export function where(net, e, step = 50) { const same = net.edges.filter(q => label(q) === label(e)); if (same.length < 2) return ''; const p = mid(e), d = Math.round(Math.hypot(p.x, p.y) / step) * step; return d ? t(', {d} m from the middle', { d }) : t(', at the middle'); }
const joins = e => { if (named(e) || e.ring) return false; const a = seek(e, 'inn'), b = seek(e, 'out'); return !!(a && b && a !== b); };
export const label = e => joins(e) ? roadName(e) : t(`{a} ${heading(e)}`, { a: roadName(e) });

export function measure(osm, netOpt, simOpt, seeds = SEEDS) {
  const each = []; let out = 0;
  for (const seed of seeds) {
    const net = buildNetwork(osm, netOpt), s = new Sim(net, { ...simOpt, seed, poses: false });
    for (let i = 0; i < WARM / DT; i++) s.step(); s.reset();
    for (let i = 0; i < RUN / DT; i++) s.step();
    each.push(s.m.delay / Math.max(1, s.m.asked)); out += s.m.out;
  }
  return { delay: each.reduce((a, b) => a + b, 0) / each.length, each, perHour: out / seeds.length / RUN * 3600 };
}
// Every option faces the same sets of traffic, so compare them set by set. A change only counts
// if it is bigger than the luck of the draw.
export function compare(base, r) {
  const d = r.each.map((v, i) => v - base.each[i]), n = d.length, m = d.reduce((a, b) => a + b, 0) / n, sd = Math.sqrt(d.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, n - 1));
  return { diff: m, real: Math.abs(m) > Math.max(1, base.delay * 0.08) && Math.abs(m) > 2.4 * sd / Math.sqrt(n) };
}

const more = (edits, es, n = 1) => { const r = { ...edits }; for (const e of es) for (const w of e.ways) r[w] = { ...(r[w] || {}), lanes: ((r[w] || {}).lanes || 0) + n }; return r; };

export function ideas(net, netOpt, simOpt) {
  const list = [], ed = netOpt.edits || {};
  if (net.signals.length) {
    if (simOpt.signals !== 'adaptive') list.push({ say: () => t(net.signals.length > 1 ? 'Make all signals adapt to queues' : 'Make the signals adapt to queues'), sim: { signals: 'adaptive' } });
    for (const c of [60, 90, 120]) if (!(simOpt.signals === 'fixed' && simOpt.cycle === c)) list.push({ say: () => t('Fixed {c} s signal cycle', { c }), sim: { signals: 'fixed', cycle: c } });
  } else if (net.places.some(p => p.kind === 'junction' && p.ins && p.ins.length >= 3)) list.push({ say: () => t('Add adaptive traffic lights'), net: { addSignals: true }, sim: { signals: 'adaptive' } });
  // A queue sits behind the pinch point, not on it. Follow the traffic on from each slow road to the
  // stretch carrying the most vehicles per lane, and widen that (and anything narrower on the way).
  const T = Math.max(1, net.edges.reduce((m, e) => Math.max(m, e.flowN), 0)), used = new Set();
  const worst = net.edges.filter(e => e.delay > 0 && e.len > 12).sort((a, b) => b.delay - a.delay).slice(0, 5);
  for (const w of worst) {
    const path = [w]; for (let e = w; path.length < 5;) { e = [...e.out].sort((a, b) => b.flowN - a.flowN)[0]; if (!e || path.includes(e)) break; path.push(e); }
    const load = e => e.flowN / e.n, tight = path.reduce((p, q) => load(q) > load(p) * 1.05 ? q : p), upto = path.slice(0, path.indexOf(tight) + 1), es = upto.filter(e => e === tight || (e !== w && e.n <= tight.n));
    const k = es.map(e => e.id).sort().join(); if (used.has(k) || used.size >= 4 || tight.n >= 6 || tight.flowN < T * 0.04) continue; used.add(k);
    list.push({ road: tight, wide: es.length > 1, say() { const twin = list.some(q => q.road && q.road !== tight && q.wide === this.wide && label(q.road) + where(net, q.road) === label(tight) + where(net, tight)), r = label(tight) + where(net, tight, twin ? 5 : 50); return t(named(tight) ? 'Extra lane on {r}' : 'Extra lane on the {r}', { r }) + (this.wide ? t(', and the stretch before it') : ''); }, net: { edits: more(ed, es) }, at: mid(tight) });
  }
  if (net.edges.some(e => e.aux)) list.push({ say: () => t('Twice the merging length'), net: { aux: 320 } });
  if (net.edges.some(e => e.rank >= 6 && e.speed > 25)) list.push({ say: () => t('Lower the fast roads to 80 km/h'), net: { speedCap: 80 } });
  list.push({ say: () => t('10% less traffic'), sim: { demand: simOpt.demand * 0.9 }, ref: true });
  return list;
}
export const mid = e => { const p = e.line.at((e.s0 + e.s1) / 2); return { x: p.x, y: p.y }; };

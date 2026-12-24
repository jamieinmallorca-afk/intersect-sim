// art.js: the drawable road surface and markings for a network, grouped by bridge level.
import { Line } from './network.js';

const inPoly = (p, x, y) => { let c = false; for (let i = 0, j = p.length - 1; i < p.length; j = i++) { const a = p[i], b = p[j]; if ((a.y > y) !== (b.y > y) && x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x) c = !c; } return c; };
const bbox = p => { let a = 1e9, b = 1e9, c = -1e9, d = -1e9; for (const q of p) { if (q.x < a) a = q.x; if (q.y < b) b = q.y; if (q.x > c) c = q.x; if (q.y > d) d = q.y; } return [a, b, c, d]; };

export function buildArt(net) {
  const levels = new Map();
  const lv = z => { if (!levels.has(z)) levels.set(z, { z, polys: [], solid: [], centre: [], dash: [], auxDash: [], stop: [], give: [], arrows: [], islands: [], sides: [] }); return levels.get(z); };
  const addPoly = (z, pts, own) => { if (pts.length < 3) return; const p = { pts, own, box: bbox(pts) }; lv(z).polys.push(p); return p; };
  const { segs, inner, rawLine, halfW, places, left } = net;
  const lines = [];                                      // candidate road-edge lines: {z, pts, side}

  for (const s of segs) {
    if (inner.has(s)) continue;
    const l = rawLine(s), W = halfW(s), a = s.ta, b = l.len - s.tb_;
    const e = s.ef || s.eb; if (!e) continue;
    const zs = e.f ? e.zs.map(z => ({ a: z.a + a, b: z.b + a, z: z.z })) : e.zs.map(z => ({ a: b - z.b, b: b - z.a, z: z.z }));
    for (const z of zs) {
      const st = l.stations(z.a, z.b, 4), L = st.map(d => l.pt(d, -W)), Rr = st.map(d => l.pt(d, W));
      addPoly(z.z, [...L, ...[...Rr].reverse()], s);
      lines.push({ z: z.z, pts: L, side: -1, own: s }, { z: z.z, pts: Rr, side: 1, own: s });
      const V = lv(z.z);
      const mid = -W + (left ? s.f : s.b_) * s.w;         // divider between directions
      if (!s.one) { const c = st.map(d => l.pt(d, mid)); if (s.f + s.b_ >= 3) V.centre.push({ pts: c, solid: true }); else if (s.rank >= 2 && s.w > 2.6) V.centre.push({ pts: c, solid: false }); }
      const n = s.f + s.b_;
      for (let i = 1; i < n; i++) { const o = -W + i * s.w; if (!s.one && Math.abs(o - mid) < 0.01) continue; const c = st.map(d => l.pt(d, o)); (s.aux && i === (left ? 1 : n - 1) ? V.auxDash : V.dash).push(c); }
    }
  }
  for (const f of net.surf) {
    addPoly(f.z, [...f.L, ...[...f.R].reverse()], f);
    if (f.divL === 'edge') lines.push({ z: f.z, pts: f.L, side: -1, own: f }); else lv(f.z).centre.push({ pts: f.L, solid: false });
    if (f.divR === 'edge') lines.push({ z: f.z, pts: f.R, side: 1, own: f });
    for (const d of f.dash) lv(f.z).dash.push(d);
  }

  for (const pl of places) {
    if (pl.kind === 'smooth' || !pl.arms.some(a => a.s.ef || a.s.eb) || !(pl.moves || []).length) continue;
    const zc = pl.conns && pl.conns.length ? Math.max(...pl.conns.map(c => c.z)) : 0; pl.z = zc;
    for (const s of pl.inner || []) { const l = rawLine(s), W = halfW(s), st = l.stations(0, l.len, 3); addPoly(zc, [...st.map(d => l.pt(d, -W)), ...st.map(d => l.pt(d, W)).reverse()], pl); }
    for (const c of pl.conns || []) { const st = c.line.stations(0, c.len, 2); addPoly(zc, [...st.map(d => c.line.pt(d, -1.45)), ...st.map(d => c.line.pt(d, 1.45)).reverse()], pl); }
    // outline through the corners of every arm, with rounded kerbs
    const arms = pl.arms.filter(a => a.s.ef || a.s.eb).map(({ s, n, loop }) => {
      const l = rawLine(s), W = halfW(s), atA = s.a === n && !loop, d = atA ? s.ta : l.len - s.tb_, sg = atA ? 1 : -1, t = l.dir(d, 1.5);
      const u = { x: t.x * sg, y: t.y * sg }, c = l.pt(d);
      return { u, c, A: { x: c.x + u.y * W, y: c.y - u.x * W }, B: { x: c.x - u.y * W, y: c.y + u.x * W }, ang: Math.atan2(c.y - pl.y, c.x - pl.x) };
    }).sort((a, b) => a.ang - b.ang);
    if (arms.length >= 2) {
      const p = [];
      arms.forEach((a, i) => {
        const b = arms[(i + 1) % arms.length]; p.push(a.A, a.B);
        const cr = a.u.x * b.u.y - a.u.y * b.u.x; let q = null;
        if (Math.abs(cr) > 0.12) { const t = ((b.A.x - a.B.x) * b.u.y - (b.A.y - a.B.y) * b.u.x) / cr, w = ((b.A.x - a.B.x) * a.u.y - (b.A.y - a.B.y) * a.u.x) / cr; if (t < 0.5 && w < 0.5 && t > -45 && w > -45) q = { x: a.B.x + a.u.x * t, y: a.B.y + a.u.y * t }; }
        if (!q) { const mx = (a.B.x + b.A.x) / 2, my = (a.B.y + b.A.y) / 2, D = Math.hypot(a.B.x - b.A.x, a.B.y - b.A.y); q = D < 14 ? { x: mx, y: my } : { x: mx + (pl.x - mx) * 0.3, y: my + (pl.y - my) * 0.3 }; }
        for (let k = 1; k < 8; k++) { const t = k / 8, m = 1 - t; p.push({ x: m * m * a.B.x + 2 * m * t * q.x + t * t * b.A.x, y: m * m * a.B.y + 2 * m * t * q.y + t * t * b.A.y }); }
      });
      if (pl.kind !== 'ring' || arms.length <= 4) addPoly(zc, p, pl);
    }
    // stop lines, give-way lines and lane arrows
    for (const e of pl.ins || []) {
      const mv = pl.moves.filter(m => m.i === e); if (!mv.length || e.ring) continue;
      const V = lv(e.zs[e.zs.length - 1].z), d = e.s1 - 0.5, yields = mv.some(m => m.cs.some(c => c.conf.some(k => k.y && !k.soft)));
      const seg = [e.line.pt(d, e.lo + 0.2), e.line.pt(d, e.hi - 0.2)];
      if (pl.signal) V.stop.push(seg); else if (yields) V.give.push(seg);
      if (e.n >= 2 && e.len > 26) for (let i = 0; i < e.n; i++) {
        const T = new Set(); for (const m of mv) if (m.map.some(q => q[0] === i)) T.add(m.t); if (!T.size) continue;
        for (const back of e.len > 70 ? [9, 42] : [9]) { const p = e.lanes[i].line.at(e.lanes[i].len - back), q = e.lanes[i].line.dir(e.lanes[i].len - back); V.arrows.push({ x: p.x, y: p.y, a: Math.atan2(q.y, q.x), t: [...T] }); }
      }
    }
  }

  // roundabout islands
  const seenRing = new Set();
  for (const s of segs) if (s.ring && !seenRing.has(s)) {
    const loop = []; let cur = s; while (cur && !seenRing.has(cur)) { seenRing.add(cur); loop.push(cur); cur = segs.find(q => q.ring && q.a === cur.b && !seenRing.has(q)); }
    if (loop.length && loop[loop.length - 1].b === loop[0].a) { const p = loop.flatMap(q => rawLine(q).slice(0, rawLine(q).len, 0, 3).slice(1)); const cx = p.reduce((a, q) => a + q.x, 0) / p.length, cy = p.reduce((a, q) => a + q.y, 0) / p.length; const W = halfW(s), isl = p.map(q => { const r = Math.hypot(q.x - cx, q.y - cy), k = Math.max(0, r - W - 0.3) / (r || 1); return { x: cx + (q.x - cx) * k, y: cy + (q.y - cy) * k }; }); if (Math.min(...isl.map(q => Math.hypot(q.x - cx, q.y - cy))) > 1.2) lv(0).islands.push(isl); }
  }

  // a road edge is painted only where there is no more tarmac beyond it
  for (const e of lines) {
    const ps = lv(e.z).polys; let run = [];
    const l = new Line(e.pts), V = lv(e.z), st = l.stations(0, l.len, 2);
    const flush = () => { if (run.length > 1) V.solid.push(run); run = []; };
    for (const d of st) {
      const o = l.pt(d, e.side * 0.35);
      if (ps.some(p => p.own !== e.own && o.x >= p.box[0] && o.x <= p.box[2] && o.y >= p.box[1] && o.y <= p.box[3] && inPoly(p.pts, o.x, o.y))) flush(); else run.push(l.pt(d, -e.side * 0.18));
    }
    flush();
  }
  for (const e of lines) lv(e.z).sides.push(e.pts);
  return [...levels.values()].sort((a, b) => a.z - b.z);
}

const path = (P, pts, close) => { P.moveTo(pts[0].x, pts[0].y); for (let i = 1; i < pts.length; i++) P.lineTo(pts[i].x, pts[i].y); if (close) P.closePath(); };
export function toPaths(levels) {
  return levels.map(L => {
    const mk = (list, close) => { const P = new Path2D(); for (const p of list) if (p.length > 1) path(P, p, close); return P; };
    return { z: L.z, road: mk(L.polys.map(p => p.pts), true), polys: L.polys.map(p => { const P = new Path2D(); path(P, p.pts, true); return P; }), sides: mk(L.sides), blobs: mk(L.polys.filter(p => p.own && p.own.kind).map(p => p.pts), true), solid: mk(L.solid), centreSolid: mk(L.centre.filter(c => c.solid).map(c => c.pts)), centreDash: mk(L.centre.filter(c => !c.solid).map(c => c.pts)), dash: mk(L.dash), aux: mk(L.auxDash), stop: mk(L.stop), give: mk(L.give), islands: mk(L.islands, true), arrows: L.arrows };
  });
}

const ink = 'rgba(255,255,255,.88)';
export function drawLevel(g, L, k, th, below) {           // g already in metres, k = px per metre
  g.lineJoin = 'round'; g.lineCap = 'butt'; g.setLineDash([]);
  const px = 1 / k;
  if (below) { g.save(); g.clip(below); g.strokeStyle = 'rgba(12,18,28,.13)'; for (const w of [3, 6, 9]) { g.lineWidth = w; g.stroke(L.sides); } g.restore(); }
  g.strokeStyle = L.z > 0 ? th.bridge : th.kerb; g.lineWidth = Math.max(L.z > 0 ? 1.7 : 1.1, 2 * px); g.stroke(L.sides); g.stroke(L.blobs);
  g.fillStyle = L.z < 0 ? th.under : th.road; for (const p of L.polys) g.fill(p);
  g.strokeStyle = g.fillStyle; g.lineWidth = Math.max(0.12, 0.6 * px); for (const p of L.polys) g.stroke(p);      // hide seams
  g.fillStyle = th.island; g.strokeStyle = th.kerb; g.lineWidth = Math.max(0.6, px); g.fill(L.islands); g.stroke(L.islands);
  if (k < 0.55) return;
  g.globalAlpha = Math.min(1, (k - 0.45) / 0.8);
  g.strokeStyle = ink; g.lineWidth = Math.max(0.16, 0.7 * px);
  g.stroke(L.solid); g.stroke(L.centreSolid);
  if (k > 1) {
    g.setLineDash([3, 5]); g.stroke(L.dash); g.setLineDash([2.5, 3]); g.stroke(L.centreDash);
    g.lineWidth = Math.max(0.3, 0.9 * px); g.setLineDash([1.6, 1.6]); g.stroke(L.aux);
    g.setLineDash([]); g.lineWidth = 0.45; g.stroke(L.stop); g.setLineDash([0.6, 0.45]); g.lineWidth = 0.4; g.stroke(L.give); g.setLineDash([]);
  }
  if (k > 2.2) { g.fillStyle = g.strokeStyle = ink; for (const a of L.arrows) arrow(g, a, th.left); }
  g.globalAlpha = 1;
}
function arrow(g, a) {
  g.save(); g.translate(a.x, a.y); g.rotate(a.a); g.lineWidth = 0.22; g.lineCap = 'butt';
  const head = (x, y, r) => { g.save(); g.translate(x, y); g.rotate(r); g.beginPath(); g.moveTo(1.3, 0); g.lineTo(0, -0.55); g.lineTo(0, 0.55); g.fill(); g.restore(); };
  g.beginPath(); g.moveTo(-2, 0); g.lineTo(a.t.includes('s') ? 1.2 : 0.2, 0); g.stroke();
  if (a.t.includes('s')) head(1.2, 0, 0);
  for (const [t, sg] of [['l', -1], ['r', 1]]) if (a.t.includes(t)) { g.beginPath(); g.moveTo(-0.6, 0); g.quadraticCurveTo(0.3, 0, 0.35, sg * 0.5); g.stroke(); head(0.35, sg * 0.45, sg * Math.PI / 2); }
  g.restore();
}
export const THEME = { road: '#5b636d', under: '#5b636d', kerb: '#c3c9cf', bridge: '#8a939d', island: '#a9c49a' };

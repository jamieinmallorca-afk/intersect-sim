// network.js: turns raw OpenStreetMap roads into a lane-level network.
//
//   OSM ways -> segments -> joined junctions -> trimmed roads -> lanes
//            -> lane-to-lane connectors -> conflicts, signals, routes
//
// Everything is in metres around the chosen centre, x = east, y = south.
// Drawing and driving both use the same lane lines, so cars cannot leave the road.

export const CLASS = {
  motorway:      { rank: 7, lanes: 2, speed: 120, w: 3.6, flow: 1150 },
  trunk:         { rank: 6, lanes: 2, speed: 90,  w: 3.5, flow: 850 },
  primary:       { rank: 5, lanes: 1, speed: 50,  w: 3.3, flow: 420 },
  secondary:     { rank: 4, lanes: 1, speed: 50,  w: 3.3, flow: 320 },
  tertiary:      { rank: 3, lanes: 1, speed: 50,  w: 3.1, flow: 190 },
  unclassified:  { rank: 2, lanes: 1, speed: 40,  w: 3.0, flow: 70 },
  residential:   { rank: 1, lanes: 1, speed: 30,  w: 2.9, flow: 45 },
  living_street: { rank: 0, lanes: 1, speed: 20,  w: 2.8, flow: 15 },
};

const LEFT_COUNTRIES = new Set('gb ie mt cy je gg im au nz jp in pk bd lk np bt th my sg id bn hk mo tl za zw zm mz mw bw na sz ls ke ug tz mu sc jm bb tt bs ag dm gd kn lc vc gy sr fj pg sb ws to ki nr tv ck'.split(' '));
export const drivesLeft = cc => LEFT_COUNTRIES.has((cc || '').toLowerCase());

const hyp = Math.hypot, clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const smooth = t => t * t * (3 - 2 * t);
const wrap = a => { while (a > Math.PI) a -= 2 * Math.PI; while (a <= -Math.PI) a += 2 * Math.PI; return a; };
const DEG = Math.PI / 180;

// ── Line: a polyline you can walk along ─────────────────────────────────────
export class Line {
  constructor(pts) {
    const p = [];
    for (const q of pts) { const l = p[p.length - 1]; if (!l || hyp(q.x - l.x, q.y - l.y) > 0.02) p.push(q); }
    if (p.length < 2) p.push({ x: (p[0] || { x: 0 }).x + 0.05, y: (p[0] || { y: 0 }).y });
    this.n = p.length;
    this.x = new Float64Array(this.n); this.y = new Float64Array(this.n); this.c = new Float64Array(this.n);
    for (let i = 0; i < this.n; i++) {
      this.x[i] = p[i].x; this.y[i] = p[i].y;
      this.c[i] = i ? this.c[i - 1] + hyp(p[i].x - p[i - 1].x, p[i].y - p[i - 1].y) : 0;
    }
    this.len = this.c[this.n - 1];
  }
  idx(s) {
    let a = 0, b = this.n - 2;
    while (a < b) { const m = (a + b + 1) >> 1; if (this.c[m] <= s) a = m; else b = m - 1; }
    return a;
  }
  at(s, o = {}) {
    const i = this.idx(s), d = this.c[i + 1] - this.c[i], t = (s - this.c[i]) / d;
    const dx = (this.x[i + 1] - this.x[i]) / d, dy = (this.y[i + 1] - this.y[i]) / d;
    o.x = this.x[i] + (this.x[i + 1] - this.x[i]) * t; o.y = this.y[i] + (this.y[i + 1] - this.y[i]) * t;
    o.dx = dx; o.dy = dy; return o;
  }
  // direction averaged over a short window, so offsets do not kink at vertices
  dir(s, h = 2) {
    const a = this.at(clamp(s - h, 0, this.len)), b = this.at(clamp(s + h, 0, this.len));
    const l = hyp(b.x - a.x, b.y - a.y) || 1; return { x: (b.x - a.x) / l, y: (b.y - a.y) / l };
  }
  pt(s, off = 0) {
    const p = this.at(clamp(s, 0, this.len)); if (!off) return { x: p.x, y: p.y };
    const d = this.dir(s); return { x: p.x - d.y * off, y: p.y + d.x * off };
  }
  stations(a, b, step = 4) {
    const n = Math.max(1, Math.ceil((b - a) / step)), r = [];
    for (let i = 0; i <= n; i++) r.push(a + (b - a) * i / n);
    return r;
  }
  slice(a, b, off = 0, step = 4) { return this.stations(a, b, step).map(s => this.pt(s, off)); }
  reversed() { const r = []; for (let i = this.n - 1; i >= 0; i--) r.push({ x: this.x[i], y: this.y[i] }); return new Line(r); }
  // nearest point: {d, s, side}
  near(px, py, sMax = Infinity) {
    let best = 1e9, bs = 0, side = 0;
    for (let i = 0; i < this.n - 1 && this.c[i] <= sMax; i++) {
      const ax = this.x[i], ay = this.y[i], ux = this.x[i + 1] - ax, uy = this.y[i + 1] - ay, L2 = ux * ux + uy * uy;
      const t = clamp(((px - ax) * ux + (py - ay) * uy) / L2, 0, 1), dx = px - ax - ux * t, dy = py - ay - uy * t, d = dx * dx + dy * dy;
      if (d < best) { best = d; bs = this.c[i] + Math.sqrt(L2) * t; side = ux * dy - uy * dx; }
    }
    return { d: Math.sqrt(best), s: bs, side };
  }
}

// centripetal Catmull-Rom, so surveyed corner points become road curves
function smoothPts(p) {
  if (p.length < 3) return p;
  const out = [p[0]];
  for (let i = 0; i < p.length - 1; i++) {
    const p1 = p[i], p2 = p[i + 1];
    const p0 = p[i - 1] || { x: 2 * p1.x - p2.x, y: 2 * p1.y - p2.y }, p3 = p[i + 2] || { x: 2 * p2.x - p1.x, y: 2 * p2.y - p1.y };
    const d1 = Math.sqrt(hyp(p1.x - p0.x, p1.y - p0.y)) || 1e-3, d2 = Math.sqrt(hyp(p2.x - p1.x, p2.y - p1.y)) || 1e-3, d3 = Math.sqrt(hyp(p3.x - p2.x, p3.y - p2.y)) || 1e-3;
    const m = k => {
      const a = (p1[k] - p0[k]) / d1 - (p2[k] - p0[k]) / (d1 + d2) + (p2[k] - p1[k]) / d2;
      const b = (p2[k] - p1[k]) / d2 - (p3[k] - p1[k]) / (d2 + d3) + (p3[k] - p2[k]) / d3;
      return [a * d2, b * d2];
    };
    const [ax, bx] = m('x'), [ay, by] = m('y'), L = d2 * d2, n = Math.max(1, Math.round(L / 4));
    for (let j = 1; j <= n; j++) {
      const t = j / n, t2 = t * t, t3 = t2 * t, h1 = 2 * t3 - 3 * t2 + 1, h2 = t3 - 2 * t2 + t, h3 = -2 * t3 + 3 * t2, h4 = t3 - t2;
      out.push({ x: h1 * p1.x + h2 * ax + h3 * p2.x + h4 * bx, y: h1 * p1.y + h2 * ay + h3 * p2.y + h4 * by });
    }
  }
  return out;
}

function bezier(a, b, c, d, n) {
  const r = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, u = 1 - t, q = u * u * u, w = 3 * u * u * t, e = 3 * u * t * t, f = t * t * t;
    r.push({ x: q * a.x + w * b.x + e * c.x + f * d.x, y: q * a.y + w * b.y + e * c.y + f * d.y });
  }
  return r;
}

// ── Reading OSM tags ────────────────────────────────────────────────────────
function readTurns(s, n) {
  if (!s) return null;
  const a = s.split('|').map(t => {
    const r = new Set();
    for (const k of t.split(';')) {
      if (/^(slight_|sharp_)?left$/.test(k)) r.add('l');
      else if (/^(slight_|sharp_)?right$/.test(k)) r.add('r');
      else if (k === 'reverse') r.add('u');
      else if (k === 'through') r.add('s');
    }
    return r;
  });
  return a.length === n && a.some(q => q.size) ? a : null;
}

export function readWay(w, edits = {}, cap = 0) {
  const t = w.tags || {}, m = /^(.+?)(_link)?$/.exec(t.highway || ''), c = m && CLASS[m[1]];
  if (!c || !w.nodes || w.nodes.length < 2 || t.area === 'yes' || t.motor_vehicle === 'no') return null;
  if (/^(no|private)$/.test(t.access || '') && !/^(yes|permissive|designated|destination)$/.test(t.motor_vehicle || '')) return null;
  const link = !!m[2], ring = /^(roundabout|circular)$/.test(t.junction || '');
  const rev = t.oneway === '-1' || t.oneway === 'reverse';
  const one = rev || /^(yes|1|true|reversible|alternating)$/.test(t.oneway || '') || ring || (m[1] === 'motorway' && t.oneway !== 'no');
  const int = k => { const v = parseInt(t[k]); return v > 0 && v < 9 ? v : 0; };
  let total = int('lanes'), f, b = 0, wd = c.w, dflt = link ? 1 : (one ? (c.rank >= 6 ? 2 : c.rank >= 5 ? 2 : 1) : 1);
  if (one) f = total || dflt;
  else {
    f = int('lanes:forward'); b = int('lanes:backward');
    if (total === 1 && !f && !b) { f = b = 1; wd = 2.5; }
    else {
      if (f && !b) b = Math.max(1, total ? total - f : f);
      if (b && !f) f = Math.max(1, total ? total - b : b);
      if (!f) { f = total ? Math.ceil(total / 2) : dflt; b = total ? Math.max(1, Math.floor(total / 2)) : dflt; }
    }
  }
  let sp = parseFloat(t.maxspeed); if (/mph/.test(t.maxspeed || '')) sp *= 1.609;
  if (!(sp > 5)) sp = link ? Math.max(40, c.speed * 0.6) : c.speed;
  if (cap && c.rank >= 6) sp = Math.min(sp, cap);
  let z = parseInt(t.layer); const tagged = !isNaN(z) || (t.bridge && t.bridge !== 'no') || (t.tunnel && t.tunnel !== 'no');
  if (isNaN(z)) z = t.bridge && t.bridge !== 'no' ? 1 : t.tunnel && t.tunnel !== 'no' ? -1 : 0;
  let tf = readTurns(one ? t['turn:lanes'] || t['turn:lanes:forward'] : t['turn:lanes:forward'], f), tb = one ? null : readTurns(t['turn:lanes:backward'], b);
  const ef = edits[w.id + 'f'] || {}, eb = edits[w.id + 'b'] || {};
  if (ef.closed && (one || eb.closed)) return null;
  if (ef.lanes) { f = clamp(f + ef.lanes, 1, 8); tf = null; }
  if (eb.lanes && !one) { b = clamp(b + eb.lanes, 1, 8); tb = null; }
  return { id: w.id, rank: c.rank, link, ring, one, rev, f, b, w: wd, sf: (ef.speed || sp) / 3.6, sb: (eb.speed || sp) / 3.6, z, tagged, tf, tb,
    cf: !!ef.closed, cb: !!eb.closed, name: t.name || '', ref: (t.ref || '').split(';')[0], flow: c.rank >= 6 && sp < 75 ? 460 : c.flow };
}

// ── Building ────────────────────────────────────────────────────────────────
export function buildNetwork(osm, opt) {
  const { lat, lon, radius = 300, left = false, edits = {}, aux = 160, speedCap = 0, addSignals = false } = opt;
  const R = left ? -1 : 1;                       // +1: the slow side is on the right
  const kx = 111320 * Math.cos(lat * DEG), ky = 110574;
  const N = new Map(), ways = [], rels = [];
  for (const e of osm.elements) {
    if (e.type === 'node') N.set(e.id, { id: e.id, x: (e.lon - lon) * kx, y: (lat - e.lat) * ky, t: e.tags || {} });
    else if (e.type === 'way') { const w = readWay(e, edits, speedCap); if (w) { w.nodes = e.nodes.filter((n, i) => n !== e.nodes[i - 1]); if (w.rev) w.nodes = [...w.nodes].reverse(); ways.push(w); } }
    else if (e.type === 'relation' && e.tags && /^(no|only)_/.test(e.tags.restriction || '')) rels.push(e);
  }
  let segId = 0, clipId = -1;
  const use = new Map();
  for (const w of ways) w.nodes.forEach((n, i) => use.set(n, (use.get(n) || 0) + (i === 0 || i === w.nodes.length - 1 ? 2 : 1)));

  // 1. split ways where roads meet, clip to the study circle
  let segs = [];
  const clipped = new Set();
  const addSeg = (w, nid) => {
    const p = nid.map(n => N.get(n)); if (p.some(q => !q) || p.length < 2) return;
    let L = 0; for (let i = 1; i < p.length; i++) L += hyp(p[i].x - p[i - 1].x, p[i].y - p[i - 1].y);
    if (L < 0.3) return;
    segs.push({ id: segId++, a: nid[0], b: nid[nid.length - 1], nid, L, one: w.one, f: w.f, b_: w.b, w: w.w, rank: w.rank, link: w.link, ring: w.ring, name: w.name, ref: w.ref, flow: w.flow,
      tf: w.tf, tb: w.tb, cf: w.cf, cb: w.cb, sf: w.sf, sb: w.sb, parts: [{ L, z: w.z, tagged: w.tagged }], ways: [w.id] });
  };
  for (const w of ways) {
    let cur = [];
    const flush = () => { if (cur.length > 1) addSeg(w, cur); cur = []; };
    for (let i = 0; i < w.nodes.length; i++) {
      const n = N.get(w.nodes[i]); if (!n) { flush(); continue; }
      const inside = hyp(n.x, n.y) <= radius, prev = i ? N.get(w.nodes[i - 1]) : null;
      if (prev && inside !== (hyp(prev.x, prev.y) <= radius)) {
        let lo = 0, hi = 1; const pin = !inside;
        for (let k = 0; k < 30; k++) { const m = (lo + hi) / 2, q = hyp(prev.x + (n.x - prev.x) * m, prev.y + (n.y - prev.y) * m) <= radius; if (q === pin) lo = m; else hi = m; }
        const c = { id: clipId--, x: prev.x + (n.x - prev.x) * lo, y: prev.y + (n.y - prev.y) * lo, t: {} };
        N.set(c.id, c); clipped.add(c.id);
        if (inside) cur = [c.id]; else { cur.push(c.id); flush(); }
      }
      if (inside) { cur.push(n.id); if (use.get(n.id) > 1 && cur.length > 1) { flush(); cur = [n.id]; } }
    }
    flush();
  }

  // drop scraps cut off by the edge of the study area
  { const up = new Map(), root = n => { while (up.has(n)) n = up.get(n); return n; }; for (const s of segs) { const a = root(s.a), b = root(s.b); if (a !== b) up.set(a, b); }
    const tot = new Map(); for (const s of segs) tot.set(root(s.a), (tot.get(root(s.a)) || 0) + s.L); segs = segs.filter(s => tot.get(root(s.a)) > 90); }

  // 2. graph helpers
  let at;
  const index = () => { at = new Map(); for (const s of segs) { for (const n of [s.a, s.b]) { if (!at.has(n)) at.set(n, []); at.get(n).push(s); } } };
  const flip = s => { [s.a, s.b] = [s.b, s.a]; s.nid = [...s.nid].reverse(); [s.f, s.b_] = [s.b_, s.f]; [s.tf, s.tb] = [s.tb, s.tf]; [s.sf, s.sb] = [s.sb, s.sf]; [s.cf, s.cb] = [s.cb, s.cf]; s.parts = [...s.parts].reverse(); s.flipped = !s.flipped; };
  // ways inside a two-way segment may point either way; remember each one's direction for edits
  for (const s of segs) s.dirs = [1];

  // short stubs whose lane count disagrees with equal neighbours are mapping noise
  index();
  for (const s of segs) if (s.L < 45 && s.one) {
    const p = (at.get(s.a) || []).filter(q => q !== s), n = (at.get(s.b) || []).filter(q => q !== s);
    if (p.length === 1 && n.length === 1 && p[0].one && n[0].one && p[0].b === s.a && n[0].a === s.b && p[0].f === n[0].f && s.f !== p[0].f) { s.f = p[0].f; s.tf = null; }
  }

  // 3. dissolve nodes where nothing happens, so one road is one segment
  const dissolve = () => {
    index(); let changed = true;
    while (changed) {
      changed = false;
      for (const [n, l] of at) {
        if (l.length !== 2 || l[0] === l[1] || clipped.has(n)) continue;
        let [p, q] = l;
        if (p.one !== q.one || p.link !== q.link || p.ring !== q.ring || p.rank !== q.rank || p.aux !== q.aux) continue;
        if (p.one) { if (p.b !== n) [p, q] = [q, p]; if (p.b !== n || q.a !== n || p.f !== q.f || p.cf !== q.cf) continue; }
        else {
          const doFlip = s => { flip(s); s.dirs = s.dirs.map(d => -d).reverse(); s.ways = [...s.ways].reverse(); };
          if (p.b !== n) { if (p.a !== n || p.b === p.a) continue; doFlip(p); }
          if (q.a !== n) doFlip(q);
          if (p.f !== q.f || p.b_ !== q.b_ || Math.abs(p.w - q.w) > 0.3 || p.cf !== q.cf || p.cb !== q.cb) continue;
        }
        const L = p.L + q.L, s = { ...p, id: segId++, b: q.b, nid: [...p.nid, ...q.nid.slice(1)], L, tf: q.tf, tb: p.tb, sf: (p.sf * p.L + q.sf * q.L) / L, sb: (p.sb * p.L + q.sb * q.L) / L,
          parts: [...p.parts, ...q.parts], ways: [...p.ways, ...q.ways], dirs: [...p.dirs, ...q.dirs], name: p.L > q.L ? p.name || q.name : q.name || p.name, ref: p.L > q.L ? p.ref || q.ref : q.ref || p.ref };
        const di = segs.indexOf(p); segs[di] = s; segs.splice(segs.indexOf(q), 1);
        at.delete(n);
        for (const m of [s.a, s.b]) at.set(m, at.get(m).map(k => k === p || k === q ? s : k));
        if (s.a === s.b) at.set(s.a, [...new Set(at.get(s.a))].flatMap(k => k === s ? [s, s] : [k]));
        changed = true; break;
      }
    }
  };
  dissolve();

  const rawLine = s => s.line || (s.line = new Line(smoothPts(s.nid.map(n => N.get(n)))));
  const setZ = s => { let c = 0; const tot = s.parts.reduce((k, p) => k + p.L, 0), f = rawLine(s).len / tot; s.zs = s.parts.map(p => { const r = { a: c * f, b: (c + p.L) * f, z: p.z, tagged: p.tagged }; c += p.L; return r; }); };
  segs = segs.filter(s => rawLine(s).len > 0.5);

  // directed view of a segment leaving / entering a node
  const outOf = (s, n) => { const r = []; if (s.a === n && !s.cf) r.push({ s, f: true }); if (s.b === n && !s.one && !s.cb) r.push({ s, f: false }); return r; };
  const into = (s, n) => { const r = []; if (s.b === n && !s.cf) r.push({ s, f: true }); if (s.a === n && !s.one && !s.cb) r.push({ s, f: false }); return r; };
  const lanesOf = d => d.f ? d.s.f : d.s.b_;
  const lineFrom = (s, n) => s.a === n ? rawLine(s) : (s.rline || (s.rline = rawLine(s).reversed()));   // outward from n
  const headOut = (d, n, r = 22) => { const l = lineFrom(d.s, n), p = l.at(0), q = l.at(Math.min(r, l.len)); return Math.atan2(q.y - p.y, q.x - p.x); };
  const headIn = (d, n, r = 22) => wrap(headOut(d, n, r) + Math.PI);
  const sideAt = (d, n, ang, r = 45) => { const l = lineFrom(d.s, n), p = l.at(0), q = l.at(Math.min(r, l.len)); return Math.cos(ang) * (q.y - p.y) - Math.sin(ang) * (q.x - p.x); };

  // Which movements are possible at a node, and is it a plain fork/merge or a real junction?
  const analyse = n => {
    const l = [...new Set(at.get(n) || [])], ins = l.flatMap(s => into(s, n)), outs = l.flatMap(s => outOf(s, n)), mv = [];
    for (const i of ins) for (const o of outs) {
      if (i.s === o.s) continue;
      const d = wrap(headOut(o, n) - headIn(i, n)), nd = wrap(headOut(o, n, 8) - headIn(i, n, 8));
      mv.push({ i, o, d, nd: Math.abs(nd) < Math.abs(d) ? nd : d });
    }
    const flat = mv.filter(m => Math.abs(m.nd) < 62 * DEG || (ins.length === 1 && outs.length === 1));
    const sharp = mv.filter(m => !flat.includes(m) && Math.abs(m.d) < 140 * DEG);
    const di = new Map(), dq_ = new Map();
    for (const m of flat) { di.set(m.i, (di.get(m.i) || 0) + 1); dq_.set(m.o, (dq_.get(m.o) || 0) + 1); }
    const star = flat.every(m => di.get(m.i) === 1 || dq_.get(m.o) === 1);
    const ring = l.some(s => s.ring);
    let kind = 'smooth';
    if (l.length >= 3 && (ring || !star || sharp.length)) kind = ring ? 'ring' : 'junction';
    // motorway forks and merges never become crossings
    if (kind === 'junction' && star && l.every(s => s.one) && l.some(s => s.rank >= 6 && !s.link) && flat.length && (ins.length === 1 || outs.length === 1)) kind = 'smooth';
    return { n, l, ins, outs, mv, flat, kind };
  };

  // 4. add the merge and exit lanes that maps leave out (SUMO calls this ramp guessing)
  index();
  const auxAt = [];
  for (const n of at.keys()) {
    const A = analyse(n); if (A.kind !== 'smooth') continue;
    const big = d => d.s.rank >= 6 && !d.s.link && d.s.one && d.s.sf > 19;
    if (A.ins.length === 1 && A.outs.length >= 2 && big(A.ins[0]) && A.outs.some(big)) {
      const need = A.outs.reduce((k, o) => k + lanesOf(o), 0) - lanesOf(A.ins[0]);
      if (need > 0) auxAt.push({ s: A.ins[0].s, n, need: Math.min(need, 2), end: 'b' });
    } else if (A.outs.length === 1 && A.ins.length >= 2 && big(A.outs[0]) && A.ins.some(big)) {
      const need = A.ins.reduce((k, o) => k + lanesOf(o), 0) - lanesOf(A.outs[0]);
      if (need > 0) auxAt.push({ s: A.outs[0].s, n, need: Math.min(need, 2), end: 'a' });
    }
  }
  const cutSeg = (s, d) => {              // split segment at distance d, returning [first, second]
    const l = rawLine(s), p = l.at(d), c = { id: clipId--, x: p.x, y: p.y, t: {} }; N.set(c.id, c);
    let acc = 0, k = 1; const P = s.nid.map(n => N.get(n)); let tot = 0; for (let i = 1; i < P.length; i++) tot += hyp(P[i].x - P[i - 1].x, P[i].y - P[i - 1].y);
    for (; k < P.length - 1; k++) { acc += hyp(P[k].x - P[k - 1].x, P[k].y - P[k - 1].y); if (acc / tot >= d / l.len) break; }
    const split = (a, b) => { const r = []; let q = 0; for (const z of s.parts) { const x = Math.max(q, a), y = Math.min(q + z.L, b); if (y > x) r.push({ ...z, L: y - x }); q += z.L; } return r; };
    const pt = s.parts.reduce((q, z) => q + z.L, 0), m = pt * d / l.len;
    const A = { ...s, id: segId++, b: c.id, nid: [...s.nid.slice(0, k), c.id], parts: split(0, m), line: new Line(l.slice(0, d)), rline: null, L: d, tf: null };
    const B = { ...s, id: segId++, a: c.id, nid: [c.id, ...s.nid.slice(k)], parts: split(m, pt), line: new Line(l.slice(d, l.len)), rline: null, L: l.len - d };
    segs.splice(segs.indexOf(s), 1, A, B); return [A, B];
  };
  const moved = new Map();
  for (const q of auxAt) {
    let s = q.s; while (moved.has(s)) { const [A, B] = moved.get(s); s = q.end === 'b' ? B : A; }
    const len = rawLine(s).len;
    if (aux < 5) continue;
    if (s.aux || len < aux * 1.35) { s.f += q.need; s.tf = null; s.aux = true; continue; }
    const [A, B] = cutSeg(s, q.end === 'b' ? len - aux : aux); moved.set(s, [A, B]);
    const t = q.end === 'b' ? B : A; t.f += q.need; t.tf = null; t.aux = true;
  }
  for (const s of segs) setZ(s);

  // 5. where roads cross without meeting and the map does not say which is on top,
  //    the bigger road goes over
  const box = s => { const l = rawLine(s); let a = 1e9, b = 1e9, c = -1e9, d = -1e9; for (let i = 0; i < l.n; i++) { a = Math.min(a, l.x[i]); b = Math.min(b, l.y[i]); c = Math.max(c, l.x[i]); d = Math.max(d, l.y[i]); } return [a, b, c, d]; };
  for (const s of segs) s.box = box(s);
  const zAt = (zs, d) => { let z = zs.length ? zs[0].z : 0; for (const k of zs) if (d >= k.a && d <= k.b) z = k.z; return z; };
  const halfW = s => (s.f + s.b_) * s.w / 2;
  for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) {
    const p = segs[i], q = segs[j], a = p.box, b = q.box;
    if (a[0] > b[2] || b[0] > a[2] || a[1] > b[3] || b[1] > a[3]) continue;
    const l = rawLine(p), m = rawLine(q);
    for (let u = 0; u < l.n - 1; u++) for (let v = 0; v < m.n - 1; v++) {
      const rx = l.x[u + 1] - l.x[u], ry = l.y[u + 1] - l.y[u], sx = m.x[v + 1] - m.x[v], sy = m.y[v + 1] - m.y[v], den = rx * sy - ry * sx;
      if (Math.abs(den) < 1e-6) continue;
      const t = ((m.x[v] - l.x[u]) * sy - (m.y[v] - l.y[u]) * sx) / den, w = ((m.x[v] - l.x[u]) * ry - (m.y[v] - l.y[u]) * rx) / den;
      if (t < 0 || t > 1 || w < 0 || w > 1) continue;
      const dp = l.c[u] + t * hyp(rx, ry), dq = m.c[v] + w * hyp(sx, sy);
      const shared = [p.a, p.b].filter(n => n === q.a || n === q.b).some(n => hyp(N.get(n).x - l.x[u], N.get(n).y - l.y[u]) < 6);
      if (shared || zAt(p.zs, dp) !== zAt(q.zs, dq)) continue;
      const sc = k => k.rank * 2 - (k.link ? 3 : 0) + k.f * 0.1, low = sc(p) >= sc(q) ? [q, dq, p] : [p, dp, q], sin = Math.max(0.35, Math.abs(den) / (hyp(rx, ry) * hyp(sx, sy)));
      const reach = (halfW(low[2]) + 3) / sin + 4;
      low[0].zs.push({ a: low[1] - reach, b: low[1] + reach, z: zAt(low[0].zs, low[1]) - 1 });
    }
  }

  // 6. join node clusters that are really one junction (dual carriageways make 2-4 nodes)
  index();
  const info = new Map(); for (const n of at.keys()) info.set(n, analyse(n));
  const par = new Map(); const find = n => { while (par.has(n) && par.get(n) !== n) n = par.get(n); return n; };
  const members = n => { const r = find(n); return [...info.keys()].filter(k => find(k) === r); };
  const cand = [];
  for (const s of segs) {
    if (s.a === s.b || s.ring || s.aux) continue;
    const A = info.get(s.a), B = info.get(s.b), L = rawLine(s).len;
    if (A.kind === 'ring' || B.kind === 'ring') continue;
    const both = A.kind === 'junction' && B.kind === 'junction';
    if (!both && A.kind !== 'junction' && B.kind !== 'junction') continue;
    const wide = [...A.l, ...B.l].some(k => k !== s && k.one && !k.link);
    const tie = both ? (wide ? 30 : 15) : 13;
    if (L <= tie) cand.push([L, s]);
  }
  cand.sort((p, q) => p[0] - q[0]);
  for (const [, s] of cand) {
    const all = [...new Set([...members(s.a), ...members(s.b)])].map(n => N.get(n));
    let D = 0; for (const p of all) for (const q of all) D = Math.max(D, hyp(p.x - q.x, p.y - q.y));
    if (D > 58) continue;
    const a = find(s.a), b = find(s.b); if (a !== b) par.set(a, b);
  }
  const groups = new Map();
  for (const n of info.keys()) { const r = find(n); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(n); }

  // 7. describe each place where roads meet
  const nodeCluster = new Map(), places = [];
  const inner = new Set();
  for (const ns of groups.values()) {
    const set = new Set(ns), kinds = ns.map(n => info.get(n).kind);
    const kind = kinds.includes('junction') ? 'junction' : kinds.includes('ring') ? 'ring' : 'smooth';
    const pl = { id: places.length, kind, ns, set, x: 0, y: 0 };
    for (const n of ns) { pl.x += N.get(n).x / ns.length; pl.y += N.get(n).y / ns.length; nodeCluster.set(n, pl); }
    places.push(pl);
  }
  for (const s of segs) if (s.a !== s.b && nodeCluster.get(s.a) === nodeCluster.get(s.b) && nodeCluster.get(s.a).ns.length > 1) { inner.add(s); (nodeCluster.get(s.a).inner = nodeCluster.get(s.a).inner || []).push(s); }

  // 8. how far each road is cut back so arms stop where the junction starts
  for (const s of segs) { s.ta = 0; s.tb_ = 0; }
  const setTrim = (s, n, v) => { if (s.a === n && s.b === n) { s.ta = Math.max(s.ta, v); s.tb_ = Math.max(s.tb_, v); } else if (s.a === n) s.ta = Math.max(s.ta, v); else s.tb_ = Math.max(s.tb_, v); };
  const clearDist = (line, hw, others, margin, cap) => {
    const bad = d => { for (const e of [-hw, 0, hw]) { const p = line.pt(d, e); for (const o of others) if (o.line.near(p.x, p.y, 160).d < o.hw + margin) return true; } return false; };
    let ok = 0;
    for (let d = 0; d <= cap; d += 1) { if (bad(d)) ok = 0; else if (++ok >= 3) return d - 2; }
    return cap;
  };
  for (const pl of places) {
    pl.arms = []; for (const n of pl.ns) for (const s of new Set(at.get(n))) if (!inner.has(s)) { pl.arms.push({ s, n }); if (s.a === s.b) pl.arms.push({ s, n, loop: true }); }
    if (pl.kind === 'smooth') {
      // group movements into forks (1->n) and merges (n->1)
      const n = pl.ns[0], A = info.get(n); pl.stars = [];
      const seen = new Set();
      for (const m of A.flat) {
        if (seen.has(m)) continue;
        const outs = A.flat.filter(k => k.i === m.i), ins = A.flat.filter(k => k.o === m.o), st = outs.length >= ins.length ? { fork: true, hub: m.i, arms: outs.map(k => k.o) } : { fork: false, hub: m.o, arms: ins.map(k => k.i) };
        (outs.length >= ins.length ? outs : ins).forEach(k => seen.add(k));
        // where a two-way road splits into two carriageways, shape the carriageway, not the two-way road
        if (outs.length === 1 && ins.length === 1 && m.i.s.one && !m.o.s.one) Object.assign(st, { fork: false, hub: m.o, arms: [m.i] });
        pl.stars.push(st);
      }
      for (const st of pl.stars) {
        const hubHead = st.fork ? headIn(st.hub, n) : headOut(st.hub, n);
        const dev = d => Math.abs(wrap((st.fork ? headOut(d, n, 40) : headIn(d, n, 40)) - hubHead));
        const score = d => d.s.rank * 1.2 - (d.s.link ? 2 : 0) + lanesOf(d) * 0.5 - dev(d) * 2;
        st.main = st.arms.reduce((p, q) => score(q) > score(p) ? q : p);
        const hw = d => halfW(d.s);
        for (const d of st.arms) {
          const l = lineFrom(d.s, n);
          let T;
          const sib = st.arms.length === 1 && d.s.one !== st.hub.s.one ? A.l.filter(k => k !== d.s && k !== st.hub.s) : [];
          if (sib.length) T = clamp(clearDist(l, hw(d), sib.map(k => ({ line: lineFrom(k, n), hw: halfW(k) })), 0.2, 60) + 3, 8, 60);
          else if (d === st.main) T = st.arms.length === 1 && lanesOf(d) === lanesOf(st.hub) && d.s.one === st.hub.s.one && Math.abs(d.s.w - st.hub.s.w) < 0.05 ? 1.5 : clamp(l.len * 0.35, 4, d.s.rank >= 6 && d.s.sf > 15 ? 70 : 18);
          else T = clamp(clearDist(l, hw(d), st.arms.filter(k => k !== d).map(k => ({ line: lineFrom(k.s, n), hw: hw(k) })), 0.2, 150) + 4, d.s.rank >= 6 && d.s.sf > 15 ? 55 : 9, 150);
          setTrim(d.s, n, Math.min(T, l.len * (d === st.main && !sib.length ? 0.45 : 0.75)));
        }
      }
    } else {
      const obst = (pl.inner || []).map(s => ({ s, line: rawLine(s), hw: halfW(s) }));
      for (const { s, n, loop } of pl.arms) {
        const l = loop ? rawLine(s).reversed() : lineFrom(s, n), h = headOut({ s }, n);
        const others = pl.arms.filter(q => q.s !== s).map(q => ({ q, line: lineFrom(q.s, q.n), hw: halfW(q.s) }))
          .filter(o => o.q.n !== n || Math.abs(wrap(headOut({ s: o.q.s }, o.q.n, 30) - h)) > 16 * DEG);
        let T = clearDist(l, halfW(s), [...others, ...obst], s.ring ? 0.3 : 1.2, s.rank >= 5 ? 34 : 28);
        T = Math.max(T, s.ring ? 1 : 3) + (s.ring ? 0 : 1.5);
        setTrim(s, n, Math.min(T, l.len * (s.ring ? 0.36 : 0.47)));
      }
    }
  }
  for (const s of segs) { const L = rawLine(s).len, k = s.ta + s.tb_, keep = Math.min(5, L * 0.3); if (k > L - keep) { const f = (L - keep) / k; s.ta *= f; s.tb_ *= f; } }

  // arms share the junction's bridge level right where they join it
  for (const pl of places) {
    if (pl.arms.length < 2) continue; const lev = pl.arms.map(({ s, n }) => zAt(s.zs, s.a === n ? s.ta : rawLine(s).len - s.tb_)); const zc = Math.max(...lev); if (lev.every(z => z === zc)) continue;
    for (const { s, n } of pl.arms) { const L = rawLine(s).len; s.zs.push(s.a === n ? { a: 0, b: Math.min(L * 0.5, s.ta + 8), z: zc } : { a: Math.max(L * 0.5, L - s.tb_ - 8), b: L, z: zc }); }
  }

  // 9. directed edges and lanes. Lane 0 is the leftmost in the direction of travel.
  const edges = [], lanes = [];
  const curveCap = (l, H = 5) => {      // comfortable speed on bends, m/s, per sample
    const v = new Float64Array(l.n).fill(99);
    for (let i = 0; i < l.n; i++) {
      const p = clamp(l.c[i] - H, 0, l.len), q = clamp(l.c[i] + H, 0, l.len), a = l.dir(p, 3), b = l.dir(q, 3), ds = Math.max(q - p, H);
      const k = Math.abs(wrap(Math.atan2(b.y, b.x) - Math.atan2(a.y, a.x))) / Math.max(ds, 2);
      v[i] = Math.max(3.5, Math.sqrt(2.6 / Math.max(k, 1e-4)));
    }
    return v;
  };
  const newLane = (o, pts) => { const l = Object.assign({ id: lanes.length, line: new Line(pts), next: [], prev: [], veh: [], ghost: [] }, o); l.len = l.line.len; lanes.push(l); return l; };
  const zCut = (zs, a, b, rev) => {     // z intervals of a stretch, in its own coordinates
    const cuts = [a, b]; for (const k of zs) for (const v of [k.a, k.b]) if (v > a && v < b) cuts.push(v);
    cuts.sort((p, q) => p - q); const r = [];
    for (let i = 0; i < cuts.length - 1; i++) { if (cuts[i + 1] - cuts[i] < 0.01) continue; const z = zAt(zs, (cuts[i] + cuts[i + 1]) / 2); const l = r[r.length - 1]; if (l && l.z === z) l.b = cuts[i + 1]; else r.push({ a: cuts[i], b: cuts[i + 1], z }); }
    return rev ? r.reverse().map(k => ({ a: b - k.b, b: b - k.a, z: k.z })) : r.map(k => ({ a: k.a - a, b: k.b - a, z: k.z }));
  };
  for (const s of segs) {
    if (inner.has(s)) continue;
    const L = rawLine(s).len, W = halfW(s);
    const mk = (f) => {
      const n = f ? s.f : s.b_, opp = f ? s.b_ : s.f, line = f ? rawLine(s) : (s.rline || (s.rline = rawLine(s).reversed()));
      const t0 = f ? s.ta : s.tb_, t1 = f ? s.tb_ : s.ta, base = left ? -W : -W + opp * s.w;
      const e = { id: edges.length, seg: s, f, n, line, t0, t1, a: f ? s.a : s.b, b: f ? s.b : s.a, w: s.w, speed: Math.max(3, f ? s.sf : s.sb), rank: s.rank, link: s.link, ring: s.ring, name: s.name, ref: s.ref, flow: s.flow, aux: s.aux,
        turn: f ? s.tf : s.tb, lanes: [], off: i => base + (i + 0.5) * s.w, lo: base, hi: base + n * s.w, out: [], inn: [], ways: s.ways.map((w, i) => w + ((s.dirs[i] > 0) === f ? 'f' : 'b')) };
      e.zs = zCut(s.zs, f ? t0 : L - (L - t1), 0, false);
      const A = f ? t0 : L - (L - t0), a0 = t0, b0 = line.len - t1;
      e.zs = zCut(f ? s.zs : s.zs.map(k => ({ a: L - k.b, b: L - k.a, z: k.z })), a0, b0, false);
      const st = line.stations(a0, b0, 4);
      for (let i = 0; i < n; i++) e.lanes.push(newLane({ edge: e, i }, st.map(q => line.pt(q, e.off(i)))));
      e.len = b0 - a0; e.s0 = a0; e.s1 = b0; edges.push(e); return e;
    };
    if (!s.cf) s.ef = mk(true); if (!s.one && !s.cb) s.eb = mk(false);
  }
  const edgeOf = d => d.f ? d.s.ef : d.s.eb;

  // 10. lane connectors
  const conns = [], surf = [];
  const addConn = (from, to, pts, o) => {
    const c = newLane({ conn: true, from, to, conf: [], res: [], z: 0, ...o }, pts);
    from.next.push(c); to.prev.push(c); conns.push(c); c.next = [to]; c.prev = [from]; return c;
  };
  const endPt = l => { const p = l.line.at(l.len); return { x: p.x, y: p.y, d: l.line.dir(l.len, 1.5) }; }, startPt = l => { const p = l.line.at(0); return { x: p.x, y: p.y, d: l.line.dir(0, 1.5) }; };

  const forkSide = (e, dir) => {         // follow the road to the next fork / last merge; which side is the ramp on?
    let cur = e, dist = 0;
    for (let k = 0; k < 12 && dist < 900; k++) {
      dist += cur.len; const pl = nodeCluster.get(dir > 0 ? cur.b : cur.a); if (!pl || pl.kind !== 'smooth') return 0;
      const d = { s: cur.seg, f: cur.f }, st = (pl.stars || []).find(q => (q.hub.s === d.s && q.hub.f === d.f) || q.arms.some(z => z.s === d.s && z.f === d.f)); if (!st) return 0;
      if (st.arms.length > 1) {
        if ((dir > 0) !== st.fork) return 0;
        const br = st.arms.find(q => q !== st.main), n = pl.ns[0], ang = dir > 0 ? headIn(st.hub, n) : headOut(st.hub, n);
        return Math.sign(sideAt(br, n, ang) - sideAt(st.main, n, ang)) || 0;
      }
      const nx = st.hub.s === d.s ? st.arms[0] : st.hub; cur = edgeOf(nx); if (!cur) return 0;
    }
    return 0;
  };

  // a point carried alongside the through road, used to peel ramps off it without a bulge
  const along = (st, H) => {
    const e = edgeOf(st.main), l = e.line, L = l.len, p = l.at(st.fork ? 0 : L), t = l.dir(st.fork ? 0 : L), off = (H.x - p.x) * -t.y + (H.y - p.y) * t.x;
    const b = l.pt(st.fork ? 0 : L, off), rx = H.x - b.x, ry = H.y - b.y;
    return d => { if (d <= L) { const q = l.pt(st.fork ? d : L - d, off), w = Math.max(0, 1 - d / 25); return { x: q.x + rx * w, y: q.y + ry * w }; } const q = l.pt(st.fork ? L : 0, off), v = l.dir(st.fork ? L : 0), x = (d - L) * (st.fork ? 1 : -1); return { x: q.x + v.x * x, y: q.y + v.y * x }; };
  };

  for (const pl of places) {
    if (pl.kind !== 'smooth') continue;
    const n = pl.ns[0];
    for (const st of pl.stars) {
      const hub = edgeOf(st.hub); if (!hub) continue;
      const ang = st.fork ? headIn(st.hub, n) : headOut(st.hub, n);
      const arms = st.arms.filter(edgeOf).sort((p, q) => sideAt(p, n, ang) - sideAt(q, n, ang));   // left to right
      const k = hub.n, total = arms.reduce((q, d) => q + lanesOf(d), 0), links = [];
      if (arms.length === 1) {
        const e = edgeOf(arms[0]), m = Math.min(k, e.n), iE = st.fork ? hub : e, oE = st.fork ? e : hub; let shift = 0;
        if (k !== e.n) {
          // which side does the extra lane sit on?
          const side = (oE.n > iE.n ? forkSide(oE, 1) : forkSide(iE, -1)) || R;
          shift = side > 0 ? 0 : Math.abs(k - e.n);
        }
        for (let i = 0; i < m; i++) links.push([k >= e.n ? i + shift : i, k >= e.n ? i : i + shift, e]);
        // too short to change lanes before the drop: let the lanes zip together instead
        if (iE.n > oE.n && iE.len < 60) for (let q = 0; q < iE.n; q++) {
          const w = st.fork ? 0 : 1; if (links.some(z => z[w] === q)) continue;
          const to = q < (st.fork ? links[0][0] : links[0][1]) ? 0 : oE.n - 1; links.push(st.fork ? [q, to, e] : [to, q, e]);
        }
      } else {
        let at0 = 0;
        arms.forEach((d, j) => {
          const e = edgeOf(d), start = j === 0 ? 0 : j === arms.length - 1 ? k - e.n : clamp(Math.min(at0, k - 1), 0, Math.max(0, k - e.n));
          for (let i = 0; i < e.n; i++) if (start + i >= 0 && start + i < k) links.push([start + i, i, e]);
          at0 = start + e.n;
        });
        for (let i = 0; i < k; i++) if (!links.some(q => q[0] === i)) {          // spare hub lane: share it with the neighbour
          const near = links.reduce((p, q) => !p || Math.abs(q[0] - i) < Math.abs(p[0] - i) ? q : p, null); if (near && st.fork) links.push([i, near[1], near[2]]);
        }
      }
      const per = new Map();
      for (const [hi, ai, e] of links) {
        const hl = hub.lanes[hi], al = e.lanes[ai]; if (!hl || !al) continue;
        // follow the arm, sliding from the hub lane onto the arm lane
        const T = st.fork ? e.t0 : e.t1, H = st.fork ? endPt(hl) : startPt(hl), ln = e.line, L = ln.len, o = e.off(ai), q = [];
        const b0 = st.fork ? ln.pt(0, o) : ln.pt(L, o), dx = H.x - b0.x, dy = H.y - b0.y, m = Math.max(2, Math.ceil(T / 4));
        const ref = arms.length > 1 && !(st.main.s === e.seg && st.main.f === e.f) ? along(st, H) : null;
        for (let j = 0; j <= m; j++) {
          const u = j / m, w = 1 - smooth(u), p = ln.pt(st.fork ? u * T : L - u * T, o);
          if (ref) { const r = ref(u * T); q.push({ x: p.x + (r.x - p.x) * w, y: p.y + (r.y - p.y) * w }); } else q.push({ x: p.x + dx * w, y: p.y + dy * w });
        }
        if (!st.fork) q.reverse();
        const zz = zAt(e.f ? e.seg.zs : e.seg.zs.map(r => ({ ...r, a: L - r.b, b: L - r.a })), st.fork ? T * 0.6 : L - T * 0.6);
        const c = addConn(st.fork ? hl : al, st.fork ? al : hl, q, { smooth: true, place: pl, z: zz, turn: 's', minor: arms.length > 1 && !(st.main.s === e.seg && st.main.f === e.f), aux: hub.aux && !st.fork });
        c.hi = hi; c.ai = ai; if (!per.has(e)) per.set(e, []); per.get(e).push(c);
      }
      // surface: blend the road edges from hub width to arm width
      for (const [e, cs] of per) {
        const T = st.fork ? e.t0 : e.t1, ln = e.line, L = ln.len, hs = cs.map(c => c.hi), as = cs.map(c => c.ai);
        const solo = arms.length === 1, hA = solo ? 0 : Math.min(...hs), hB = solo ? k - 1 : Math.max(...hs), aA = 0, aB = e.n - 1;
        const h = st.fork ? hub.line.len - hub.t1 : hub.t0, HL = hub.line.pt(h, hub.off(hA) - hub.w / 2), HR = hub.line.pt(h, hub.off(hB) + hub.w / 2);
        const oL = e.off(aA) - e.w / 2, oR = e.off(aB) + e.w / 2, A0 = ln.pt(st.fork ? 0 : L, oL), B0 = ln.pt(st.fork ? 0 : L, oR), Lp = [], Rp = [], m = Math.max(2, Math.ceil(T / 4));
        const minor = arms.length > 1 && !(st.main.s === e.seg && st.main.f === e.f), rL = minor && along(st, HL), rR = minor && along(st, HR);
        for (let j = 0; j <= m; j++) {
          const u = j / m, w = 1 - smooth(u), d = st.fork ? u * T : L - u * T, a = ln.pt(d, oL), b = ln.pt(d, oR);
          if (minor) { const p = rL(u * T), q = rR(u * T); Lp.push({ x: a.x + (p.x - a.x) * w, y: a.y + (p.y - a.y) * w }); Rp.push({ x: b.x + (q.x - b.x) * w, y: b.y + (q.y - b.y) * w }); continue; }
          Lp.push({ x: a.x + (HL.x - A0.x) * w, y: a.y + (HL.y - A0.y) * w }); Rp.push({ x: b.x + (HR.x - B0.x) * w, y: b.y + (HR.y - B0.y) * w });
        }
        const dash = []; const sc = [...cs].sort((p, q) => p.hi - q.hi || p.ai - q.ai);
        for (let j = 1; j < sc.length; j++) if (sc[j].hi === sc[j - 1].hi + 1 && sc[j].ai === sc[j - 1].ai + 1) {
          const a = sc[j - 1].line, b = sc[j].line, r = []; for (let u = 0; u <= 8; u++) { const p = a.at(a.len * u / 8), q = b.at(b.len * u / 8); r.push({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }); } dash.push(r);
        }
        const divL = e.seg.one || left ? 'edge' : 'mid', divR = e.seg.one || !left ? 'edge' : 'mid';
        surf.push({ z: cs[0].z, L: Lp, R: Rp, dash, place: pl, divL, divR, segs: [e.seg, hub.seg], own: e.seg });
      }
      // more lanes arriving than leaving: the ramp gives way
      { const by = new Map(); for (const cs of per.values()) for (const c of cs) { if (!by.has(c.to)) by.set(c.to, []); by.get(c.to).push(c); } for (const g of by.values()) if (g.length > 1) pl.merge = true; }
    }
  }

  // 11. junction movements
  // turn bans apply at one node between two ways, so walk the junction node by node
  const wayAt = (s, n) => s.a === n ? s.ways[0] : s.ways[s.ways.length - 1];
  const byVia = new Map();
  for (const r of rels) {
    const g = k => r.members.filter(m => m.role === k).map(m => m.ref), v = r.members.find(m => m.role === 'via' && m.type === 'node'); if (!v) continue;
    if (!byVia.has(v.ref)) byVia.set(v.ref, []); byVia.get(v.ref).push({ no: /^no_/.test(r.tags.restriction), from: g('from'), to: g('to') });
  }
  const allowed = (n, w1, w2) => {
    for (const r of byVia.get(n) || []) { if (!r.from.includes(w1)) continue; if (r.no ? r.to.includes(w2) : !r.to.includes(w2)) return false; }
    return true;
  };
  for (const pl of places) {
    if (pl.kind === 'smooth') continue;
    const ins = [], outs = [];
    for (const { s, n, loop } of pl.arms) { if (loop) continue; for (const d of into(s, n)) if (edgeOf(d)) ins.push(edgeOf(d)); for (const d of outOf(s, n)) if (edgeOf(d)) outs.push(edgeOf(d)); }
    pl.ins = [...new Set(ins)]; pl.outs = [...new Set(outs)];
    const steps = n => (pl.inner || []).flatMap(q => [...(q.a === n && !q.cf ? [[q, q.b]] : []), ...(q.b === n && !q.one && !q.cb ? [[q, q.a]] : [])]);
    const reach = e => {                    // every exit this approach can legally get to
      const got = new Set(), seen = new Set(), q = [[e.b, wayAt(e.seg, e.b), e.seg]];
      while (q.length) {
        const [n, w, from] = q.pop(), k = n + '|' + w; if (seen.has(k)) continue; seen.add(k);
        for (const o of pl.outs) if (o.a === n && o.seg !== from && allowed(n, w, wayAt(o.seg, n))) got.add(o);
        for (const [g, m] of steps(n)) if (g !== from && allowed(n, w, wayAt(g, n))) q.push([m, wayAt(g, m), g]);
      }
      return got;
    };
    pl.moves = [];
    for (const i of pl.ins) {
      const ok = reach(i), hi = (() => { const d = i.lanes[0].line.dir(i.lanes[0].len, 4); return Math.atan2(d.y, d.x); })();
      let mv = [];
      for (const o of pl.outs) {
        if (!ok.has(o) || (o.seg === i.seg && o.seg.a !== o.seg.b)) continue;
        const d = o.lanes[0].line.dir(0, 4), D = wrap(Math.atan2(d.y, d.x) - hi), P = endPt(i.lanes[0]), Q = startPt(o.lanes[0]);
        const uturn = Math.abs(D) > 152 * DEG && !(i.ring || o.ring);
        // a side road that only touches a ring must join it, not cross to its own exit
        if (pl.kind === 'ring' && !i.ring && !o.ring && pl.outs.some(q => q.ring)) continue;
        mv.push({ i, o, D, uturn });
      }
      if (mv.some(m => !m.uturn)) mv = mv.filter(m => !m.uturn);
      if (!mv.length) continue;
      mv.sort((p, q) => p.D - q.D);                                  // left to right
      // name the turns: the straightest one within reach is "straight on"
      const st = mv.reduce((p, q) => Math.abs(q.D) < Math.abs(p.D) ? q : p);
      for (const m of mv) m.t = m === st && Math.abs(m.D) < 50 * DEG ? 's' : m.D < (Math.abs(st.D) < 50 * DEG ? st.D : 0) ? 'l' : 'r';
      if (i.ring) for (const m of mv) m.t = m.o.ring ? 's' : 'x';
      // lanes for each movement
      const n = i.n, sets = mv.map(() => new Set()), idx = t => mv.map((m, j) => m.t === t ? j : -1).filter(j => j >= 0);
      const L = idx('l'), S = idx('s'), Rr = idx('r'), slow = left ? L : Rr, fast = left ? Rr : L;
      if (i.turn && !i.ring) for (let q = 0; q < n; q++) { const T = i.turn[q]; for (const [k, J] of [['l', L], ['s', S], ['r', Rr]]) if (T.has(k)) { if (J.length) J.forEach(j => sets[j].add(q)); else if (k !== 's' && S.length && T.size === 1) S.forEach(j => sets[j].add(q)); } if (!T.size) S.forEach(j => sets[j].add(q)); }
      else if (n === 1) sets.forEach(s => s.add(0));
      else if (S.length) {
        const fl = left ? n - 1 : 0, sl = left ? 0 : n - 1;
        const dedicated = fast.length && n >= 3;
        fast.forEach(j => sets[j].add(fl)); slow.forEach(j => sets[j].add(sl));
        for (let q = 0; q < n; q++) if (!(dedicated && q === fl)) S.forEach(j => sets[j].add(q));
      } else {                                                       // T-stem: split the lanes
        const J = [...L, ...Rr];
        if (!L.length || !Rr.length) J.forEach(j => { for (let q = 0; q < n; q++) sets[j].add(q); });
        else { const cut = clamp(Math.round(n * L.length / J.length), 1, n - 1); for (let q = 0; q < n; q++) (q < cut ? L : Rr).forEach(j => sets[j].add(q)); }
      }
      if (i.ring) mv.forEach((m, j) => { sets[j].clear(); const sl = left ? 0 : n - 1; if (m.o.ring) for (let q = 0; q < n; q++) sets[j].add(q); else { sets[j].add(sl); if (n > 1 && m.o.n > 1) sets[j].add(left ? 1 : n - 2); } });
      mv.forEach((m, j) => {
        let q = [...sets[j]].sort((a, b) => a - b);
        if (!q.length) q = [m.t === 'l' ? 0 : m.t === 'r' ? n - 1 : Math.min(n - 1, Math.floor(n / 2))];
        const M = m.o.n; let map;
        if (m.t === 'l') map = q.map((v, k) => [v, Math.min(k, M - 1)]);
        else if (m.t === 'r' || m.t === 'x') map = q.map((v, k) => [v, Math.max(0, M - (q.length - k))]);
        else {
          if (q.length > M) q = left ? q.slice(-M) : q.slice(0, M).length === M && fast.length && n > M ? q.slice(q.length - M) : q.slice(0, M);
          const sh = q.length === M ? 0 : left ? 0 : M - q.length; map = q.map((v, k) => [v, k + (i.n === M ? clamp(v - k, 0, M - q.length) : sh)]);
        }
        if (q.length > M && m.t !== 's') { const seen = new Set(); map = (m.t === 'l' ? map : map.reverse()).filter(z => !seen.has(z[1]) && seen.add(z[1])); }
        m.map = map; m.cs = [];
        if (m.t === 'x') m.t = 'r';
      });
      // no lane may lead nowhere: a spare lane shares its neighbour's movement and merges
      const usedL = new Set(mv.flatMap(m => m.map.map(q => q[0])));
      for (let q = 0; q < n; q++) if (!usedL.has(q)) {
        let b = null; for (const m of mv) for (const z of m.map) { const d = Math.abs(z[0] - q) + (m.t === 's' ? 0 : 0.5); if (!b || d < b.d) b = { d, m, z }; }
        const t = clamp(b.z[1] + (q - b.z[0]), 0, b.m.o.n - 1); b.m.map = [...b.m.map, [q, t]];
      }
      mv.forEach(m => {
        for (const [a, b] of m.map) {
          const A = endPt(i.lanes[a]), B = startPt(m.o.lanes[b]), D = hyp(B.x - A.x, B.y - A.y), cr = A.d.x * B.d.y - A.d.y * B.d.x; let h1 = D * 0.38, h2 = D * 0.38;
          if (Math.abs(cr) > 0.25) { const t = ((B.x - A.x) * B.d.y - (B.y - A.y) * B.d.x) / cr, u = ((B.x - A.x) * A.d.y - (B.y - A.y) * A.d.x) / cr; if (t > 0 && u < 0) { h1 = Math.min(t * 0.62, D * 0.9); h2 = Math.min(-u * 0.62, D * 0.9); } }
          const pts = bezier(A, { x: A.x + A.d.x * h1, y: A.y + A.d.y * h1 }, { x: B.x - B.d.x * h2, y: B.y - B.d.y * h2 }, B, Math.max(5, Math.ceil(D / 1.5)));
          const zi = i.zs[i.zs.length - 1], zo = m.o.zs[0];
          m.cs.push(addConn(i.lanes[a], m.o.lanes[b], pts, { place: pl, turn: m.t, ang: m.D, z: Math.max(zi ? zi.z : 0, zo ? zo.z : 0), move: m }));
        }
      });
      pl.moves.push(...mv);
    }
  }

  // speed limits per lane sample: posted limit, bends, and braking into bends
  for (const l of lanes) {
    const lim = l.conn ? Math.min(Math.max(l.from.edge.speed, l.to.edge.speed), l.smooth ? 99 : Math.max(l.from.edge.speed, l.to.edge.speed)) : l.edge.speed;
    // mapped points on fast roads are coarse, so judge their bends over a longer stretch
    const ed = l.conn ? l.to.edge : l.edge, H = l.conn && !l.smooth ? 5 : ed.rank >= 6 ? 18 : 9;
    l.v = curveCap(l.line, H); if (l.smooth && !l.minor) l.v.fill(99); for (let i = 0; i < l.v.length; i++) l.v[i] = Math.min(l.v[i], lim);
  }
  for (let pass = 0; pass < 3; pass++) for (const l of lanes) {
    let nx = 99; for (const k of l.next) nx = Math.min(nx, l.conn || l.next.length === 1 ? k.v[0] : 99);
    const v = l.v, c = l.line.c; v[v.length - 1] = Math.min(v[v.length - 1], Math.max(nx, 3.5));
    for (let i = v.length - 2; i >= 0; i--) v[i] = Math.min(v[i], Math.sqrt(v[i + 1] ** 2 + 2 * 1.6 * (c[i + 1] - c[i])));
  }

  // paths leaving the same lane share tarmac until they separate
  for (const l of lanes) if (!l.conn && l.next.length > 1) for (const p of l.next) {
    p.sib = [];
    for (const q of l.next) if (q !== p) { let d = 0; const L = Math.min(p.len, q.len); while (d < L) { const a = p.line.at(d), b = q.line.at(d); if (hyp(a.x - b.x, a.y - b.y) > 2.3) break; d += 1; } p.sib.push({ o: q, d }); }
  }

  // 12. signals
  for (const c of conns) { const a = c.from.edge, b = c.to.edge; (b.inn0 = b.inn0 || []).includes(a) || b.inn0.push(a); }
  const sigNear = (e, reach, depth = 1) => {        // a signal node on this approach, close to the line?
    const l = e.line, ids = e.f ? e.seg.nid : [...e.seg.nid].reverse(); let hit = false;
    for (const id of ids) { const n = N.get(id); if (n.t.highway === 'traffic_signals' || n.t.crossing === 'traffic_signals') { const q = l.near(n.x, n.y); if (q.d < 3 && l.len - q.s < reach) { const dir = n.t['traffic_signals:direction'] || n.t.direction; hit = hit || !dir || dir === 'both' || true; } } }
    return hit || (depth > 0 && l.len < reach && e.inn0 && e.inn0.some(p => sigNear(p, reach - l.len, depth - 1)));
  };
  const signNear = (e) => { const ids = e.f ? e.seg.nid : [...e.seg.nid].reverse(), l = e.line; let r = ''; for (const id of ids) { const t = N.get(id).t.highway; if (t === 'give_way' || t === 'stop') { const n = N.get(id), q = l.near(n.x, n.y); if (l.len - q.s < 25) r = t; } } return r; };
  for (const pl of places) {
    if (pl.kind === 'smooth') continue;
    const own = pl.ns.some(n => /traffic_signals/.test(N.get(n).t.highway || '')) || (pl.inner || []).some(s => s.nid.some(n => N.get(n).t.highway === 'traffic_signals'));
    const arm = pl.ins.filter(e => !e.ring && sigNear(e, 45)).length;
    pl.signal = pl.ins.length >= 2 && (own || arm >= Math.max(1, pl.ins.length / 2)) && !(pl.kind === 'ring' && !arm && !own);
    if (pl.kind === 'ring' && pl.ins.length < 2) pl.signal = false;
    if (addSignals && pl.kind === 'junction' && pl.ins.length >= 3) pl.signal = true;
  }

  // 13. conflicts between connector paths, and who gives way
  const arrive = e => { const d = e.lanes[0].line.dir(e.lanes[0].len, 5); return Math.atan2(d.y, d.x); };
  for (const pl of places) {
    const cs = conns.filter(c => c.place === pl); pl.conns = cs;
    if (pl.kind === 'smooth' && !pl.merge) continue;
    // approach priority
    const pr = new Map();
    if (pl.kind !== 'smooth') {
      for (const e of pl.ins) { const g = signNear(e); pr.set(e, e.ring ? 1000 : e.rank * 10 - (e.link ? 15 : 0) - (g ? 200 : 0)); }
      const top = Math.max(...pr.values()), lead = pl.ins.filter(e => pr.get(e) === top);
      if (lead.length > 2 && !lead[0].ring) {                     // same class everywhere: the straightest pair is the main road
        let best = null; for (const a of lead) for (const b of lead) if (a.id < b.id) { const q = Math.abs(Math.abs(wrap(arrive(a) - arrive(b))) - Math.PI) - (a.name && a.name === b.name ? 1 : 0) - (a.n + b.n) * 0.05; if (!best || q < best[0]) best = [q, a, b]; }
        if (best && lead.length === 3) for (const e of lead) if (e !== best[1] && e !== best[2]) pr.set(e, top - 5);
        if (best && lead.length > 3 && best[1].name && best[1].name === best[2].name) for (const e of lead) if (e !== best[1] && e !== best[2]) pr.set(e, top - 5);
      }
    }
    const samp = cs.map(c => c.line.stations(0, c.len, 1).map(s => c.line.at(s)));
    const wide = 2.25;
    for (let i = 0; i < cs.length; i++) for (let j = i + 1; j < cs.length; j++) {
      const p = cs[i], q = cs[j]; if (p.from === q.from || Math.abs(p.z - q.z) > 0) continue;
      const same = p.to === q.to; if (p.from.edge === q.from.edge && !same) continue;
      const A = samp[i], B = samp[j]; let a0 = -1, a1 = -1, b0 = 1e9, b1 = -1;
      for (let u = 0; u < A.length; u++) for (let v = 0; v < B.length; v++) if (hyp(A[u].x - B[v].x, A[u].y - B[v].y) < wide) { if (a0 < 0) a0 = u; a1 = u; if (v < b0) b0 = v; if (v > b1) b1 = v; }
      if (a0 < 0) continue;
      const fa = p.len / (A.length - 1), fb = q.len / (B.length - 1), ra = [a0 * fa, same ? p.len : a1 * fa], rb = [b0 * fb, same ? q.len : b1 * fb];
      // who yields?
      let y;                                                        // +1: p yields, -1: q yields, 0: first come
      let soft = false;
      if (pl.kind === 'smooth') y = p.from.edge === q.from.edge ? 0 : p.minor === q.minor ? (p.from.edge.n > q.from.edge.n ? -1 : 1) : p.minor ? 1 : -1;
      else {
        const pp = pr.get(p.from.edge), pq = pr.get(q.from.edge), cross = left ? 'r' : 'l';
        const opp = Math.abs(Math.abs(wrap(arrive(p.from.edge) - arrive(q.from.edge))) - Math.PI) < 50 * DEG;
        if (opp && (p.turn === cross) !== (q.turn === cross)) { y = p.turn === cross ? 1 : -1; soft = true; }
        if (!(pl.signal && soft)) {
          if (pp !== pq) y = pp < pq ? 1 : -1;
          else if (y === undefined) { const rel = wrap(arrive(q.from.edge) - arrive(p.from.edge)); y = Math.abs(rel) > 130 * DEG || Math.abs(rel) < 20 * DEG ? 0 : (rel < 0) === !left ? 1 : -1; }
        }
      }
      p.conf.push({ o: q, a: ra[0], b: ra[1], oa: rb[0], ob: rb[1], y: y > 0, first: y === 0, soft, same });
      q.conf.push({ o: p, a: rb[0], b: rb[1], oa: ra[0], ob: ra[1], y: y < 0, first: y === 0, soft, same });
    }
    for (const c of cs) c.gate = c.conf.length > 0 || !!pl.signal;
  }

  // signal stages: opposite approaches run together, everyone else takes a turn
  const signals = [];
  for (const pl of places) {
    if (!pl.signal) continue;
    const app = pl.ins.filter(e => conns.some(c => c.from.edge === e)); if (app.length < 2) { pl.signal = null; for (const c of pl.conns) c.gate = c.conf.length > 0; continue; }
    const left_ = new Set(app), stages = [];
    const clash = (a, b) => pl.conns.some(p => p.from.edge === a && p.conf.some(k => k.o.from.edge === b && !k.soft && !k.same));
    const order = [...app].sort((p, q) => q.rank - p.rank || q.n - p.n);
    for (const e of order) {
      if (!left_.has(e)) continue; left_.delete(e); const st = [e];
      for (const g of order) if (left_.has(g)) { const dA = Math.abs(wrap(arrive(g) - arrive(e))); if ((dA > 135 * DEG || dA < 25 * DEG) && st.every(k => !clash(k, g))) { st.push(g); left_.delete(g); } }
      stages.push(st);
    }
    for (const g of [...stages]) if (g.length === 1 && stages.length > 2) for (const h of stages) if (h !== g && h.every(k => !clash(k, g[0]))) { h.push(g[0]); stages.splice(stages.indexOf(g), 1); break; }
    if (stages.length < 2) { pl.signal = null; for (const c of pl.conns) c.gate = c.conf.length > 0; continue; }
    const sg = { place: pl, stages: stages.map(es => ({ edges: es, w: Math.max(...es.map(e => e.flow * Math.max(0.6, 1 / Math.sqrt(e.n)))) })) }; pl.signal = sg; signals.push(sg);
    stages.forEach((es, i) => es.forEach(e => { e.signal = sg; e.stage = i; }));
  }
  for (const c of conns) for (const k of c.conf) if (c.place.signal && k.soft && c.from.edge.stage !== k.o.from.edge.stage) k.soft = false;

  // 14. edge graph, where traffic comes from and goes to
  for (const c of conns) { const a = c.from.edge, b = c.to.edge; if (!a.out.includes(b)) { a.out.push(b); b.inn.push(a); } }
  const sources = [], sinks = [];
  for (const e of edges) {
    const pa = nodeCluster.get(e.a), pb = nodeCluster.get(e.b);
    const deadA = !e.inn.length, deadB = !e.out.length, cut = n => clipped.has(n);
    const stub = !cut(e.a) && !(e.link || e.seg.one) && e.rank < 4 ? 0.25 : 1;
    if (deadA) sources.push({ edge: e, w: e.flow * e.n * (e.link ? 0.6 : 1) * (e.rank >= 6 ? 1 : 1 / Math.sqrt(e.n)) * stub });
    if (deadB) sinks.push({ edge: e, w: e.flow * e.n * (e.link ? 0.6 : 1) * (e.rank >= 6 ? 1 : 1 / Math.sqrt(e.n)) * (!cut(e.b) && !(e.link || e.seg.one) && e.rank < 4 ? 0.25 : 1) });
  }
  // cost to every exit, for routing and re-routing
  const free = e => e.len / Math.min(e.speed, Math.max(...e.lanes.map(l => l.v.reduce((p, q) => p + q, 0) / l.v.length))) + 1 + (e.ring ? 0.5 : 0);
  for (const e of edges) e.free = free(e);
  for (const k of sinks) {
    const d = new Float64Array(edges.length).fill(Infinity); d[k.edge.id] = k.edge.free; const q = [k.edge];
    while (q.length) { let b = 0; for (let i = 1; i < q.length; i++) if (d[q[i].id] < d[q[b].id]) b = i; const e = q.splice(b, 1)[0]; for (const p of e.inn) { const v = d[e.id] + p.free + (p.rank < 3 && e.rank < 3 ? 4 : 0); if (v < d[p.id] - 1e-9) { d[p.id] = v; if (!q.includes(p)) q.push(p); } } }
    k.dist = d;
  }
  const key = e => e.ref || e.name;
  for (const s of sources) {
    const he = arrive(s.edge); let tot = 0; s.to = [];
    for (const k of sinks) {
      const d = k.dist[s.edge.id]; if (!isFinite(d) || k.edge === s.edge && sinks.length > 1 && s.edge.out.length) continue;
      const samePlace = k.edge.seg === s.edge.seg && k.edge !== s.edge; if (samePlace) continue;
      let w = k.w; const hd = Math.abs(wrap(arrive(k.edge) - he));
      if (key(k.edge) && key(k.edge) === key(s.edge)) w *= hd < 80 * DEG ? 3 : 0.15; else if (hd > 150 * DEG && s.edge.rank >= 6) w *= 0.35;
      if (w > 0) { s.to.push({ sink: k, w }); tot += w; }
    }
    s.tot = tot;
  }
  const src = sources.filter(s => s.tot > 0);

  // name it like a road sign would
  const nm = new Map(); for (const e of edges) { const k = key(e); if (k) nm.set(k, Math.max(nm.get(k) || 0, e.rank * 100 + e.n * 20 - Math.min(90, hyp(e.line.at(e.line.len / 2).x, e.line.at(e.line.len / 2).y) / 8) - (e.link ? 150 : 0))); }
  const names = [...nm.entries()].sort((a, b) => b[1] - a[1]).map(q => q[0]);

  return { lat, lon, radius, left, kx, ky, edges, lanes, conns, places, segs, inner, surf, signals, sources: src, sinks, names, nodes: N, halfW, rawLine, zAt,
    stats: { roads: segs.length, lanes: lanes.length - conns.length, movements: conns.length, junctions: places.filter(p => p.kind === 'junction').length, rings: new Set(segs.filter(s => s.ring).flatMap(s => [s.a])).size, signals: signals.length, merges: places.filter(p => p.kind === 'smooth' && p.stars.some(s => s.arms.length > 1)).length },
    unproject: (x, y) => ({ lat: lat - y / ky, lon: lon + x / kx }) };
}

// ── Finding junctions worth simulating ──────────────────────────────────────
export function findJunctions(osm, lat, lon) {
  const kx = 111320 * Math.cos(lat * DEG), ky = 110574, N = new Map(), inc = new Map();
  for (const e of osm.elements) if (e.type === 'node') N.set(e.id, { x: (e.lon - lon) * kx, y: (lat - e.lat) * ky, sig: (e.tags || {}).highway === 'traffic_signals' });
  for (const e of osm.elements) {
    if (e.type !== 'way') continue; const w = readWay(e); if (!w) continue;
    w.nodes = e.nodes; e.nodes.forEach((n, i) => { if (!inc.has(n)) inc.set(n, []); inc.get(n).push({ w, end: i === 0 || i === e.nodes.length - 1 }); });
  }
  const cands = [];
  for (const [id, l] of inc) {
    const n = N.get(id); if (!n) continue; const deg = l.reduce((k, q) => k + (q.end ? 1 : 2), 0); if (deg < 3) continue;
    const top = Math.max(...l.map(q => q.w.rank)), mw = l.some(q => (q.w.rank === 7 || (q.w.rank === 6 && q.w.sf > 21)) && !q.w.link && q.w.one) && l.some(q => q.w.link), ring = l.some(q => q.w.ring);
    if (top < 2) continue;
    const keys = l.map(q => [q.w.ref || q.w.name, q.w.rank - (q.w.link ? 1.5 : 0)]).filter(k => k[0]);
    cands.push({ x: n.x, y: n.y, mw, ring, sig: n.sig, sc: l.reduce((k, q) => k + q.w.rank * (q.end ? 1 : 2), 0), keys });
  }
  const out = [], used = new Set();
  const grow = (c, d, ok) => { const g = [c]; used.add(c); for (let i = 0; i < g.length; i++) for (const q of cands) if (!used.has(q) && ok(q) && hyp(q.x - g[i].x, q.y - g[i].y) < d && hyp(q.x - c.x, q.y - c.y) < 650) { used.add(q); g.push(q); } return g; };
  const push = (g, type) => {
    const x = g.reduce((k, q) => k + q.x, 0) / g.length, y = g.reduce((k, q) => k + q.y, 0) / g.length, nm = new Map(); for (const q of g) for (const [k, r] of q.keys) nm.set(k, (nm.get(k) || 0) + 1 + r * 3);
    const spread = Math.max(...g.map(q => hyp(q.x - x, q.y - y)));
    const names = [...nm.entries()].sort((a, b) => b[1] - a[1]).map(k => k[0]).slice(0, 2);
    const radius = type === 'interchange' ? clamp(spread + 170, 380, 700) : type === 'roundabout' ? clamp(spread + 130, 150, 260) : clamp(spread + 170, 180, 260);
    out.push({ x, y, type, names, radius, lat: lat - y / ky, lon: lon + x / kx, score: Math.max(...g.map(q => q.sc)) + (type === 'interchange' ? 25 : type === 'roundabout' ? 6 : 0) + (g.some(q => q.sig) ? 5 : 0) + g.length * 0.5 });
  };
  for (const c of cands.filter(q => q.mw)) if (!used.has(c)) push(grow(c, 330, q => q.mw), 'interchange');
  for (const c of cands.filter(q => q.ring)) if (!used.has(c)) push(grow(c, 45, q => q.ring), 'roundabout');
  for (const c of cands.filter(q => q.sc >= 7).sort((a, b) => b.sc - a.sc)) if (!used.has(c)) push(grow(c, 32, () => true), 'junction');
  return out.sort((a, b) => b.score - a.score);
}

// sim.js: microscopic traffic on the lane network.
//   car following  - Intelligent Driver Model (Treiber et al.)
//   lane changing  - MOBIL for overtaking, plus must-change logic for exits and lane ends
//   junctions      - time-gap acceptance on real path conflicts, signals, no blocking the box
// No drawing or page code here, so it also runs headless for the "test fixes" comparison.

export const DT = 0.2;
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;

function rng(seed) { let a = seed >>> 0; return () => { a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

const PAINT = ['#f4f5f6', '#f4f5f6', '#e3e6e8', '#c9ced3', '#c9ced3', '#8d959d', '#8d959d', '#3a4149', '#22272d', '#22272d', '#2f5f9e', '#6f9cc9', '#a3352f', '#c8553d', '#4d6b57', '#d9c79e'];

export class Sim {
  constructor(net, o = {}) {
    this.net = net; this.o = { demand: 1, signals: 'adaptive', cycle: 60, seed: 7, inflow: {}, poses: true, ...o };
    this.rand = rng(this.o.seed); this.t = 0; this.k = 0; this.id = 0; this.cars = []; this.routes = new Map(); this.removed = 0;
    for (const l of net.lanes) { l.veh = []; l.res = []; l.ghost = []; l.sp = 0; l.spN = 0; }
    this.src = net.sources.map(s => ({ s, key: s.edge.ways[0], q: [], next: 0 }));
    for (const s of this.src) s.next = this.gap(s) * this.rand();
    for (const g of net.signals) { g.i = 0; g.t = 0; g.state = 'g'; g.last = 0; }
    for (const e of net.edges) { e.delay = 0; e.flowN = 0; e.nVeh = 0; }
    this.reset();
  }
  reset() { this.m = { t0: this.t, delay: 0, out: 0, trip: 0, tripDelay: 0, asked: 0, stopT: 0, dist: 0, time: 0 }; for (const e of this.net.edges) { e.delay = 0; e.flowN = 0; } }
  rate(s) { const f = this.o.inflow[s.key]; return (f !== undefined ? f : s.s.w * this.o.demand) / 3600; }     // vehicles per second
  gap(s) { const r = this.rate(s); return r > 1e-6 ? -Math.log(1 - this.rand() * 0.9999) / r : 1e9; }
  setDemand(d) { this.o.demand = d; for (const s of this.src) if (s.next > this.t + 600 || s.next > this.t) s.next = this.t + this.gap(s); }

  // ── Routes ──
  route(edge, sink) {
    const key = edge.id + '|' + sink.edge.id; let r = this.routes.get(key); if (r) return r;
    const E = [edge]; let e = edge;
    while (e !== sink.edge && E.length < 400) { let b = null, bd = Infinity; for (const n of e.out) if (sink.dist[n.id] < bd) { bd = sink.dist[n.id]; b = n; } if (!b) return null; E.push(b); e = b; }
    // need[i][lane]: lane changes still to make from this lane for the rest of the trip
    const need = E.map(q => new Float32Array(q.n));
    for (let i = E.length - 2; i >= 0; i--) {
      const q = E[i], nx = need[i + 1], w = need[i], ok = [];
      for (let a = 0; a < q.n; a++) { let v = Infinity; for (const c of q.lanes[a].next) if (c.to.edge === E[i + 1]) v = Math.min(v, nx[c.to.i] * 0.95); w[a] = v; if (v < Infinity) ok.push(a); }
      for (let a = 0; a < q.n; a++) if (w[a] === Infinity) for (const b of ok) w[a] = Math.min(w[a], Math.abs(a - b) + w[b]);
      const base = w.slice(); for (let a = 0; a < q.n; a++) for (let b = 0; b < q.n; b++) w[a] = Math.min(w[a], base[b] + Math.abs(a - b));
    }
    r = { E, need, sink, free: E.reduce((k, q) => k + q.free, 0) }; this.routes.set(key, r); return r;
  }
  pickSink(s) { let v = this.rand() * s.tot; for (const q of s.to) { v -= q.w; if (v <= 0) return q.sink; } return s.to[s.to.length - 1].sink; }

  spawn() {
    for (const S of this.src) {
      while (S.next <= this.t) {
        S.next += this.gap(S); this.m.asked++;
        const r = this.route(S.s.edge, this.pickSink(S.s)); if (!r) continue;
        const truck = this.rand() < (S.s.edge.rank >= 5 ? 0.07 : 0.025), van = !truck && this.rand() < 0.1;
        S.q.push({ r, truck, van, f: 0.9 + this.rand() * 0.22, p: this.rand(), T: 1.0 + this.rand() * 0.5, at: this.t });
        if (S.q.length > 400) S.q.shift();
      }
      if (!S.q.length) continue;
      const d = S.q[0], e = S.s.edge, need = d.r.need[0]; let best = null, bg = 0;
      for (let i = 0; i < e.n; i++) {
        const l = e.lanes[i], tail = l.veh[l.veh.length - 1], g = tail ? tail.s - tail.len : 1e3;
        const sc = Math.min(g, 60) - need[i] * 40 - (d.truck ? Math.abs(i - (this.net.left ? 0 : e.n - 1)) * 40 : 0) + this.rand() * 5;
        if (g > (d.truck ? 16 : 9) + Math.min(tail ? tail.v : 0, 30) * 0.7 && (!best || sc > bg)) { best = l; bg = sc; }
      }
      if (!best) continue;
      S.q.shift();
      const tail = best.veh[best.veh.length - 1], len = d.truck ? 11 : d.van ? 5.6 : 4.1 + d.p * 0.7;
      const v0 = best.v[0] * d.f, v = tail ? Math.min(v0, Math.sqrt(Math.max(0, tail.v * tail.v + 2 * 2.2 * Math.max(0, tail.s - tail.len - len - 3)))) : v0;
      const c = { id: ++this.id, lane: best, s: Math.min(len * 0.6, best.len * 0.5), v, a: 0, len, w: d.truck ? 2.45 : d.van ? 2.0 : 1.82, truck: d.truck, van: d.van, f: d.f, T: d.T + (d.truck ? 0.4 : 0), am: d.truck ? 0.9 : 1.7, bm: 2.2,
        Tc: 1, r: d.r, ri: 0, conn: null, go: false, cd: 2 + d.p * 3, lat: 0, wait: 0, hold: 0, t0: this.t, queued: this.t - d.at, col: d.truck ? ['#e9ebed', '#dfe3e6', '#4d6d92', '#b9543f'][Math.floor(d.p * 4)] : PAINT[Math.floor(d.p * PAINT.length)], coop: null, coopT: 0, brake: false, hist: [], prev: null };
      c.Tc = tail ? Math.min(c.T, 0.8) : c.T; c.conn = this.choose(c); best.veh.push(c); this.cars.push(c); this.pose(c); c.p0 = c.p1;
    }
  }

  // best connector from this lane towards the next road on the route
  choose(c, lane = c.lane) {
    const nx = c.r.E[c.ri + 1]; if (!nx) return null; let b = null, bs = Infinity;
    for (const k of lane.next) if (k.to.edge === nx) { const s = c.r.need[c.ri + 1][k.to.i] * 10 + k.to.veh.length * 0.3 + (b && Math.abs(k.to.i - lane.i) > Math.abs(b.to.i - lane.i) ? 0.1 : 0); if (s < bs) { bs = s; b = k; } }
    return b;
  }

  idm(c, v0, gap, dv, T = c.Tc, al = 0) {
    const v = c.v, free = v <= v0 ? 1 - (v / Math.max(v0, 0.1)) ** 4 : -Math.min(2, (v - v0) * 0.6) / c.am;
    if (gap > 250) return c.am * free;
    const ss = 1.8 + Math.max(0, v * T + v * dv / (2 * Math.sqrt(c.am * c.bm))), q = ss / Math.max(gap, 0.15);
    // plain IDM slams on the brakes when someone cuts in; real drivers brake for what the leader is
    // actually doing (Kesting's constant-acceleration heuristic)
    const idm = c.am * (free - q * q); if (gap < 1.6 || idm > -2) return Math.max(-8, idm);
    return Math.max(-8, idm, -(dv > 0 ? dv * dv / (2 * Math.max(gap - 1, 0.4)) * 1.15 : 0) - (al < 0 ? -al : 0) - 1.6 * Math.min(1, 6 / gap) - 0.4);
  }
  // braking for a fixed line: firm but no harder than needed
  halt(c, v0, d) { const need = c.v * c.v / (2 * Math.max(d, 0.2)); return Math.max(-8, this.idm(c, v0, Math.max(d, 0.1), c.v, c.T), d < 1.2 ? -8 : -need * 1.2 - 0.3); }

  // ── Signals ──
  stepSignals() {
    const mode = this.o.signals;
    for (const g of this.net.signals) {
      if (mode === 'off') { g.state = 'off'; continue; } if (g.state === 'off') g.state = 'g';
      g.t += DT; const n = g.stages.length, st = g.stages[g.i];
      if (g.state === 'g') {
        let end;
        if (mode === 'fixed') { const W = g.stages.reduce((k, q) => k + q.w, 0), use = Math.max(10 * n, this.o.cycle - 5 * n); end = g.t >= Math.max(7, use * st.w / W); }
        else {                                      // adaptive: hold green while cars keep coming, end early if nobody is there
          const near = (es, d) => es.some(e => e.lanes.some(l => l.veh.some(c => l.len - c.s < d && c.conn))), others = g.stages.some((q, i) => i !== g.i && near(q.edges, 60));
          const moving = st.edges.some(e => e.lanes.some(l => l.veh.some(c => { const d = l.len - c.s; return d < 12 + c.v * 2.2 && (c.v > 1.5 || g.t < 4); })));
          end = others && g.t >= 7 && (!moving || g.t >= Math.min(55, this.o.cycle * 0.75));
        }
        if (end) { g.state = 'a'; g.t = 0; }
      } else if (g.state === 'a') { if (g.t >= 3) { g.state = 'r'; g.t = 0; } }
      else if (g.t >= 1.6) {
        let j = (g.i + 1) % n;
        if (mode !== 'fixed') for (let k = 0; k < n; k++) { const q = (g.i + 1 + k) % n; if (g.stages[q].edges.some(e => e.lanes.some(l => l.veh.some(c => l.len - c.s < 60)))) { j = q; break; } }
        g.i = j; g.state = 'g'; g.t = 0;
      }
    }
  }
  light(e) { const g = e.signal; return !g || g.state === 'off' ? 'none' : g.i === e.stage ? g.state : 'r'; }

  // ── Junction rules ──
  // front position of u measured along connector o (negative = still on the way to it)
  along(u, o) { return u.lane === o ? u.s : u.lane === o.from ? u.s - o.from.len : u.lane === o.to ? o.len + u.s : u.lane.conn && u.lane.from === o.to ? o.len + o.to.len + u.s : 1e4; }
  reach(c, d) { const a = c.am * 0.75, v = c.v; if (d <= 0) return 0; const vm = Math.max(5, Math.min(14, (c.lane.edge ? c.lane.edge.speed : 12))); if (v >= vm) return d / v; const da = (vm * vm - v * v) / (2 * a); return d <= da ? (Math.sqrt(v * v + 2 * a * d) - v) / a : (vm - v) / a + (d - da) / vm; }

  blocked(c, k, pos) {
    // would c, now at `pos` on its connector, clash on conflict k?
    const o = k.o, tin = this.reach(c, k.a - 1 - pos), tout = this.reach(c, k.b + c.len + 0.5 - pos), patient = c.hold < 20;
    for (const u of o.res) {
      if (u === c) continue; const p = this.along(u, o); if (p > 9e3 || p - u.len > k.ob + 0.4) continue;
      if (p > k.oa - 0.5) {                                             // it is in the shared space now
        const clear = (k.ob + u.len - p) / Math.max(u.v, 0.8); if (k.same ? false : clear < tin - 0.6) continue; return true;
      }
      const ui = this.reach(u, k.oa - p), uo = this.reach(u, k.ob + u.len - p);
      if (u.v < 0.4 && u.hold > 0.6) { if (!(k.first && u.id < c.id && patient)) continue; }      // it is waiting for someone itself
      if (tout + 0.4 < ui || uo + 0.4 < tin) continue;
      return true;
    }
    if (!k.y || (c.hold > 45)) return false;
    // anyone with priority arriving in the same time window?
    if (o.from.edge.signal && this.net.signals.length && this.light(o.from.edge) === 'r') return false;
    const G = c.hold > 12 ? 0.6 : 1.2;
    const test = (u, d) => { if (u.v < 0.6 && (u.hold > 0.6 || u.a < 0.1)) return false; const ui = this.reach(u, d + k.oa), uo = this.reach(u, d + k.ob + u.len); return !(tout + G < ui || uo + 0.6 < tin); };
    const L = o.from;
    for (const u of L.veh) { const d = L.len - u.s; if (d > 140) break; if (u !== c && u.conn === o && !u.go && test(u, d)) return true; }
    if (L.len < 90) for (const f of L.prev) {
      for (const u of f.veh) if (u.r.E[u.ri + 2] === o.to.edge && test(u, f.len - u.s + L.len)) return true;
      if (L.len + f.len < 90) for (const u of f.from.veh) { const d = f.from.len - u.s; if (d > 70) break; if (u.conn === f && u.r.E[u.ri + 2] === o.to.edge && test(u, d + f.len + L.len)) return true; }
    }
    return false;
  }

  mayGo(c, k, dist) {
    const L = this.light(c.lane.edge), stopA = c.v * c.v / (2 * Math.max(dist, 0.5));
    if (L === 'r') return false; if (L === 'a' && stopA < 3) return false;
    if (!k.smooth || k.place.merge) {                                    // do not block the box
      const t = k.to, tail = t.veh[t.veh.length - 1]; let room = tail ? tail.s - tail.len : 1e3, slow = !tail || tail.v < 3;
      if (tail && tail.v >= 3) room += tail.v * 2;
      if (room < 60) for (const b of t.prev) for (const u of b.res) if (u !== c && u.lane !== t && u.lane !== c.lane || (u !== c && u.go && u.lane === c.lane && u.conn === k)) room -= u.len + 2.5;
      if (slow && !k.smooth && room < c.len + 2.5 && c.hold < 90) return false;
    }
    // two lanes into one: take turns
    if (stopA < 2.6) for (const q of k.conf) if (q.same && q.first) { const r = q.o.from.veh[0]; if (r && r.conn === q.o && !r.go && r.v < 1 && r.hold > 2.5 && r.hold > c.hold) return false; }
    for (const q of k.conf) { if (q.soft && c.lane.edge.signal && this.light(c.lane.edge) !== 'none' && q.a > 6) continue; if (this.blocked(c, q, -dist)) return false; }
    return true;
  }

  // the same place across the road, measured on the neighbouring lane
  across(l, s, t) { const a = l.line, b = t.line; if (a.n !== b.n) return s / l.len * t.len; const i = a.idx(clamp(s, 0, l.len)), f = (s - a.c[i]) / (a.c[i + 1] - a.c[i]); return clamp(b.c[i] + f * (b.c[i + 1] - b.c[i]), 0, t.len); }
  // rearmost thing on a lane, counting cars that are still moving out of it
  tail(l) { let u = l.veh[l.veh.length - 1] || null, s = u ? u.s : 1e9; for (const g of l.ghost) { const q = this.across(g.lane, g.s, l); if (q < s) { s = q; u = g; } } return u ? { u, s } : null; }

  // ── One step ──
  step() {
    this.t += DT; this.k++; this.stepSignals(); this.spawn();
    const lanes = this.net.lanes, active = [];
    for (const l of lanes) if (l.veh.length) active.push(l);
    for (const l of active) for (let i = 0; i < l.veh.length; i++) l.veh[i].a = this.accel(l.veh[i], l, i);
    for (const l of active) if (!l.conn && l.edge.n > 1) for (const c of [...l.veh]) if (c.lane === l && (c.id + this.k) % 3 === 0) this.changeLane(c, l);
    // move
    for (const c of this.cars) {
      const v1 = Math.max(0, c.v + c.a * DT); c.s += (c.v + v1) / 2 * DT; this.m.dist += (c.v + v1) / 2 * DT; c.brake = c.a < -0.7 || v1 < 0.3; c.v = v1; c.cd -= DT; if (c.Tc < c.T) c.Tc = Math.min(c.T, c.Tc + DT * 0.09);
      const e = c.lane.conn ? c.lane.to.edge : c.lane.edge, lost = DT * Math.max(0, 1 - v1 / (c.lane.v[c.lane.line.idx(clamp(c.s, 0, c.lane.len))] * Math.min(1, c.f)));
      this.m.delay += lost; e.delay += lost; this.m.time += DT; if (v1 < 0.5) { c.wait += DT; this.m.stopT += DT; } else c.wait = 0;
      if (c.from && (Math.abs(c.lat) < 1.1 || c.lane.conn || c.lane.edge !== c.from.edge)) { c.from.ghost = c.from.ghost.filter(u => u !== c); c.from = null; }
      if (c.lat) { const m = (0.12 + Math.min(1.1, v1 * 0.13)) * DT; c.lat = Math.abs(c.lat) <= m ? 0 : c.lat - Math.sign(c.lat) * m; }
      if (!c.lane.conn) { c.lane.sp += v1; c.lane.spN++; }
      if (c.s >= c.lane.len) this.advance(c);
      if (!c.lane.conn && !c.conn && c.lane.next.length && c.r.E[c.ri + 1]) {        // missed the turning: carry on and re-plan, as people do
        const left = c.lane.len - c.s, fast = c.lane.edge.rank >= 6 && c.lane.edge.speed > 19; if (fast ? left < 8 + v1 * 1.4 : left < 6 && c.wait > 4) this.replan(c);
      }
      if (c.wait > 150 && !(c.lane.edge && this.light(c.lane.edge) === 'r')) this.unstick(c);
    }
    for (const S of this.src) { this.m.delay += S.q.length * DT; S.s.edge.delay += S.q.length * DT; }
    for (const c of this.cars) if (c.gone && c.from) { c.from.ghost = c.from.ghost.filter(u => u !== c); c.from = null; }
    if (this.cars.some(c => c.gone)) this.cars = this.cars.filter(c => !c.gone);
    if (this.k % 4 === 0) for (const k of this.net.conns) if (k.res.length) k.res = k.res.filter(u => !u.gone && this.along(u, k) - u.len < k.len && this.along(u, k) < 9e3);
    if (this.o.poses) for (const c of this.cars) { c.p0 = c.p1; this.pose(c); }
  }

  accel(c, l, i) {
    const v = c.v; let v0 = l.v[l.line.idx(clamp(c.s, 0, l.len))] * c.f; if (c.truck) v0 = Math.min(v0, 24.5);
    // slow for the bend beyond the end of this lane
    const nx = l.conn ? l.to : c.conn, left = l.len - c.s; if (nx) v0 = Math.min(v0, Math.sqrt((nx.v[0] * c.f) ** 2 + 2 * 1.6 * Math.max(0, left)));
    let a = this.idm(c, v0, 1e3, 0);
    // leader: this lane, then on along the route
    for (const g of l.ghost) if (g !== c) { const q = this.across(g.lane, g.s, l); if (q > c.s) a = Math.min(a, this.idm(c, v0, Math.max(0.3, q - g.len - c.s), v - g.v)); }
    if (i > 0) { const u = l.veh[i - 1]; a = Math.min(a, this.idm(c, v0, u.s - u.len - c.s, v - u.v, c.Tc, u.a)); }
    else {
      let d = left, k = l.conn ? l.to : c.conn, ri = c.ri + (l.conn ? 1 : 0), hops = 0; const look = 30 + v * 5;
      while (k && d < look && hops++ < 5) {
        const z = this.tail(k); if (z) { a = Math.min(a, this.idm(c, v0, d + z.s - z.u.len, v - z.u.v)); break; }
        d += k.len; if (k.conn) { k = k.to; ri++; } else { const E = c.r.E[ri + 1]; k = E ? k.next.find(q => q.to.edge === E) : null; }
      }
      // a car that has just peeled off on another path still has its tail in our way
      if (!l.conn && c.conn && c.conn.sib) for (const q of c.conn.sib) if (q.o.veh.length) { const u = q.o.veh[q.o.veh.length - 1]; if (u.s - u.len < q.d) a = Math.min(a, this.idm(c, v0, left + u.s - u.len, v - u.v)); }
    }
    if (l.conn) {
      if (l.sib) for (const q of l.sib) if (c.s < q.d) for (const u of q.o.veh) if ((u.s > c.s || (u.s === c.s && u.id < c.id)) && u.s - u.len < q.d) a = Math.min(a, this.idm(c, v0, Math.max(0.2, u.s - u.len - c.s), v - u.v));
      // waiting inside the junction to turn across oncoming traffic
      let held = false;
      for (const q of l.conf) if ((q.soft || (q.first && false)) && c.s < q.a - 0.5 && this.blocked(c, q, c.s)) { a = Math.min(a, this.halt(c, v0, q.a - 1.2 - c.s)); held = true; }
      if (held) c.hold += DT; else c.hold = Math.max(0, c.hold - DT);
    } else {
      const k = c.conn;
      if (!k) { if (c.r.E[c.ri + 1]) a = Math.min(a, left < v * v / 5 + 6 ? this.halt(c, v0, left - 1) : 9); }       // wrong lane: its end is a wall
      else if (k.gate) {
        const zone = v * v / 3 + v * 0.8 + 5;
        if (c.go && left > 1.5) { const L = this.light(l.edge); if ((L === 'r' || L === 'a') && v * v / (2 * left) < 2.6) { c.go = false; k.res = k.res.filter(u => u !== c); } }
        if (!c.go) {
          const L = this.light(l.edge); let ok = i === 0 || l.veh[i - 1].go || l.veh[i - 1].conn !== k ? true : false;
          if (left < zone && ok) ok = this.mayGo(c, k, left); else ok = left >= zone && L !== 'r' && L !== 'a';
          if (ok && left < v * v / 4.4 + v * 0.4 + 3) { c.go = true; c.hold = 0; k.res.push(c); }
          else if (!ok) { a = Math.min(a, this.halt(c, v0, left - 0.8)); if (v < 0.5 && L !== 'r' && L !== 'a') c.hold += DT; else if (L === 'r') c.hold = 0; }
        }
      } else if (left < 30 && !c.go) { c.go = true; k.res.push(c); }
      // let someone in who has to move over
      if (c.coop && c.coopT > this.t && c.coop.lane !== l && c.coop.lane.edge === l.edge) { const u = c.coop, g = u.s - u.len - c.s; if (g > 0) a = Math.min(a, Math.max(g < 6 ? -3.8 : -2.6, this.idm(c, v0, Math.max(0.5, g), v - u.v, 0.5))); }
    }
    return clamp(a, -8, c.am);
  }

  changeLane(c, l) {
    if (c.lat && Math.abs(c.lat) > 0.6) return;
    const e = l.edge, need = c.r.need[c.ri], here = need[l.i], left = l.len - c.s, more = c.ri + 1 < c.r.E.length;
    const motor = e.rank >= 6 && e.speed > 19; let must = 0;
    if (more && here > 0.4) { const reachD = (motor ? 260 : 60) + here * Math.max(c.v, 8) * (motor ? 14 : 8); if (left < reachD) must = clamp(1.15 - left / reachD, 0.2, 1); }
    if (!must && (c.cd > 0 || c.v < 3 || left < 25)) return;
    if (left < 2 && !(must && !c.conn)) return;
    const slow = this.net.left ? -1 : 1; let best = null, bi = 0;
    for (const d of [-1, 1]) {
      const t = e.lanes[l.i + d]; if (!t) continue; const nd = need[t.i];
      if (must && nd >= here) continue;
      if (!must && more && nd > here) { const reachD = (motor ? 500 : 90) + nd * Math.max(c.v, 8) * 16; if (left < reachD || nd - here > 0 && left < 900) continue; }
      // neighbours on the target lane
      const sx = this.across(l, c.s, t); let ld = null, fl = null; for (const u of t.veh) { if (u.s >= sx) ld = u; else { fl = u; break; } }
      let gl = ld ? ld.s - ld.len - sx : 1e3, gf = fl ? sx - c.len - fl.s : 1e3;
      if (t.ghost.some(g => { const q = this.across(g.lane, g.s, t); return q - g.len < sx + 2 && q > sx - c.len - 2; })) continue;
      if (!ld) { const k = this.choose(c, t); if (k) { const z = this.tail(k); if (z) { gl = t.len - sx + z.s - z.u.len; ld = z.u; } } }
      const crawl = must && c.v < 1.5 && (!fl || fl.v < 1.5) && (!ld || ld.v < 1.5 || gl > 3), minG = crawl ? 0.5 : must ? 1.2 + (1 - must) * 1.5 : 2.5, TT = must ? 0.55 - 0.3 * must : 0.9;     // drivers accept short gaps when they have to merge
      const aN = this.idm(c, 60, Math.max(gl, 0.1), c.v - (ld ? ld.v : c.v), TT), aF = fl ? this.idm(fl, 60, Math.max(gf, 0.1), fl.v - c.v, TT) : 0;
      const safe = must ? 2 + must * 2 : 2, okGap = crawl ? gl > minG && gf > minG : gl > minG && gf > minG && aF > -safe && aN > -safe - 0.5;
      if (must) {
        if (okGap) { best = t; bi = 9; break; }
        // ask the first driver who can comfortably make room to do so
        if (must > 0.3 && fl) for (let j = t.veh.indexOf(fl); j < t.veh.length; j++) { const u = t.veh[j], g = sx - c.len - u.s; if (g > 60) break; if (g > (u.v < 0.5 ? 0.9 : 0.6) + Math.max(0, u.v * u.v - c.v * c.v) / (u.coop === c && u.coopT > this.t - 1 ? 8 : 5)) { u.coop = c; u.coopT = this.t + 0.8; break; } }
        if (ld && left < 200 && gl < 25) c.a = Math.min(c.a, Math.max(-2, this.idm(c, 40, Math.max(gl, 0.3), c.v - ld.v)));
        continue;
      }
      if (!okGap) continue;
      const i = l.veh.indexOf(c), me = l.veh[i - 1], back = l.veh[i + 1];
      const aO = me ? this.idm(c, l.v[l.line.idx(c.s)] * c.f, me.s - me.len - c.s, c.v - me.v) : c.am * 0.3;
      const aB0 = fl ? this.idm(fl, t.v[0] * fl.f, ld ? ld.s - ld.len - fl.s : 1e3, ld ? fl.v - ld.v : 0) : 0;
      let gain = Math.min(aN, c.am) - aO - 0.2 * (aB0 - aF); if (motor && e.n > 1) gain += d === slow ? 0.28 : -0.12;
      if (gain > 0.3 && gain > bi) { best = t; bi = gain; }
    }
    if (!best) return;
    // move over; both drivers then ease back to their normal spacing
    { const s2 = this.across(l, c.s, best); let ld = null, fl = null; for (const u of best.veh) { if (u.s >= s2) ld = u; else { fl = u; break; } } if (ld) c.Tc = Math.min(c.Tc, clamp((ld.s - ld.len - s2 - 1.8) / Math.max(c.v, 3), 0.25, c.T)); if (fl) fl.Tc = Math.min(fl.Tc, clamp((s2 - c.len - fl.s - 1.8) / Math.max(fl.v, 3), 0.25, fl.T)); }
    if (c.go && c.conn) { c.conn.res = c.conn.res.filter(u => u !== c); c.go = false; }
    const p = l.line.pt(clamp(c.s, 0, l.len)), s2 = this.across(l, c.s, best), q = best.line.pt(s2), t = best.line.dir(s2);
    c.lat += (p.x - q.x) * -t.y + (p.y - q.y) * t.x; if (c.s > c.len) c.hist = []; if (c.from) c.from.ghost = c.from.ghost.filter(u => u !== c); c.from = l; l.ghost.push(c);
    l.veh.splice(l.veh.indexOf(c), 1); c.lane = best; c.s = s2;
    let j = best.veh.findIndex(u => u.s < s2); if (j < 0) j = best.veh.length; best.veh.splice(j, 0, c);
    c.conn = this.choose(c); c.cd = 3 + this.rand() * 3; c.hold = 0;
  }

  advance(c) {
    let guard = 0;
    while (c.s >= c.lane.len && guard++ < 6) {
      const l = c.lane; let n;
      if (l.conn) n = l.to; else { if (c.ri >= c.r.E.length - 1) return this.leave(c); n = c.conn; if (!n) { c.s = l.len - 0.01; c.v = 0; return; } if (!c.go) { c.go = true; n.res.push(c); } }
      if (c.from) { c.from.ghost = c.from.ghost.filter(u => u !== c); c.from = null; }
      const j = l.veh.indexOf(c); if (j >= 0) l.veh.splice(j, 1);
      c.s -= l.len; c.hist.unshift(l); if (c.hist.length > 4) c.hist.pop(); c.lane = n;
      let q = n.veh.findIndex(u => u.s < c.s); if (q < 0) q = n.veh.length; n.veh.splice(q, 0, c);
      if (!n.conn) { c.ri++; c.go = false; c.hold = 0; c.conn = this.choose(c); n.edge.flowN++; }
    }
  }
  leave(c) { const j = c.lane.veh.indexOf(c); if (j >= 0) c.lane.veh.splice(j, 1); c.gone = true; this.m.out++; const T = this.t - c.t0 + c.queued; this.m.trip += T; this.m.tripDelay += Math.max(0, T - c.r.free); }

  replan(c) {
    const l = c.lane; let best = null, bv = Infinity;
    for (const k of l.next) for (const q of this.net.sinks) { const d = q.dist[k.to.edge.id]; if (!isFinite(d)) continue; const v = (q === c.r.sink ? 0 : 500) + d + this.rand() * 60; if (v < bv) { bv = v; best = { k, q }; } }
    if (!best) return false; const j = this.route(best.k.to.edge, best.q); if (!j) return false;
    const key = 'x' + l.edge.id + '|' + best.k.to.edge.id + '|' + best.q.edge.id; let r = this.routes.get(key);
    if (!r) { const w = new Float32Array(l.edge.n).fill(9); for (const z of l.edge.lanes) if (z.next.some(n => n.to.edge === best.k.to.edge)) w[z.i] = 0; r = { E: [l.edge, ...j.E], need: [w, ...j.need], sink: best.q, free: j.free + l.edge.free }; this.routes.set(key, r); }
    c.r = r; c.ri = 0; c.wait = 0; c.conn = this.choose(c); this.missed = (this.missed || 0) + 1; return true;
  }
  unstick(c) { if (c.wait > 240) { const l = c.lane, j = l.veh.indexOf(c); if (j >= 0) l.veh.splice(j, 1); c.gone = true; this.removed++; } }

  // ── Where to draw a car: front and rear points follow the lane, so it turns like a car ──
  pose(c) {
    const l = c.lane; const f = l.line.pt(clamp(c.s, 0, l.len)); let s = c.s - c.len, q = l, i = 0;
    while (s < 0 && i < c.hist.length) { q = c.hist[i++]; s += q.len; }
    let b; if (s >= 0) b = q.line.pt(s); else { const t = q.line.dir(0); const o = q.line.pt(0); b = { x: o.x + t.x * s, y: o.y + t.y * s }; }
    if (c.lat) { const t = l.line.dir(clamp(c.s, 0, l.len)); f.x -= t.y * c.lat; f.y += t.x * c.lat; const k = Math.sign(c.lat) * Math.min(Math.abs(c.lat) + 0.25 * Math.min(1, c.v / 8) * Math.min(1, Math.abs(c.lat)), 6); if (q === l) { b.x -= t.y * k; b.y += t.x * k; } }
    c.p1 = { x: (f.x + b.x) / 2, y: (f.y + b.y) / 2, a: Math.atan2(f.y - b.y, f.x - b.x), z: l.conn ? l.z : this.zOf(l, c.s) };
  }
  zOf(l, s) { const Z = l.edge.zs; if (Z.length === 1) return Z[0].z; const p = s / l.len * l.edge.len; for (const z of Z) if (p <= z.b) return z.z; return Z[Z.length - 1].z; }

  stats() {
    let flow = 0, slow = 0, stop = 0, sp = 0; for (const c of this.cars) { const v0 = c.lane.v[c.lane.line.idx(clamp(c.s, 0, c.lane.len))]; if (c.v < 1.5) stop++; else if (c.v < v0 * 0.55) slow++; else flow++; sp += c.v; }
    const T = Math.max(1, this.t - this.m.t0), q = this.src.reduce((k, s) => k + s.q.length, 0);
    return { flow, slow, stop, n: this.cars.length, queue: q, speed: this.cars.length ? sp / this.cars.length * 3.6 : 0, perHour: this.m.out / T * 3600, delay: this.m.delay / Math.max(1, this.m.asked), T };
  }
  demandPerHour() { return this.src.reduce((k, s) => k + this.rate(s) * 3600, 0); }
}

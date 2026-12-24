// app.js: the page. Map view, controls, road editing and the fix tests.
import { buildNetwork, findJunctions } from './network.js';
import { buildArt, toPaths, drawLevel, THEME } from './art.js';
import { Sim, DT } from './sim.js';
import { findPlace, fetchRoads, sideOfRoad, AREA } from './osm.js';
import { ideas, label, mid, compare } from './lab.js';
import { t, fail, lang, setLang, whole as fmt, one, paintPage } from './i18n.js';

const $ = id => document.getElementById(id), clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const MODEL = 'claude-sonnet-5-6';
const EXAMPLES = [
  { name: 'Ma-20 / Ma-13, Palma', file: 'palma', lat: 39.588919, lon: 2.665804, r: 520, type: 'interchange', names: ['Ma-20', 'Ma-13'], place: 'Palma' },
  { name: 'Leeds city centre', file: 'leeds', lat: 53.798637, lon: -1.536029, r: 250, type: 'roundabout', names: ['A61', 'Eastgate'], left: true, place: 'Leeds' },
  { name: 'Freeway interchange, Arizona', file: 'scottsdale', lat: 33.630631, lon: -111.890409, r: 330, type: 'interchange', names: ['AZ 101 Loop', 'Frank Lloyd Wright Blvd'], place: 'Scottsdale' },
  { name: 'A56 crossroads, Sale', file: 'sale-a56', lat: 53.445959, lon: -2.3069, r: 200, names: ['A56', 'A5145'], left: true, place: 'Sale' },
];
const S = { osm: null, at: null, net: null, sim: null, art: null, below: [], found: [], left: false, place: '', edits: {}, inflow: {}, netX: {}, demand: 0.55, signals: 'adaptive', cycle: 60, playing: true, rate: 2, heat: true, pick: null, hist: [], log: [], worker: null };

// ── View: a web-mercator camera, so the optional background map lines up ────
const cv = $('view'), g = cv.getContext('2d'); let W = 0, H = 0, dpr = 1;
const cam = { lat: 39.585, lon: 2.67, k: 0.6 };                        // k = pixels per metre
const mx = lon => (lon + 180) / 360, my = lat => { const s = Math.sin(lat * Math.PI / 180); return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI); };
const ilat = y => { const n = Math.PI * (1 - 2 * y); return Math.atan(Math.sinh(n)) * 180 / Math.PI; };
const world = () => cam.k * 40075016.686 * Math.cos(cam.lat * Math.PI / 180);                 // pixels for the whole world
const toScreen = (x, y) => { const c = centre(); return { x: W / 2 + (x - c.x) * cam.k, y: H / 2 + (y - c.y) * cam.k }; };
const centre = () => S.net ? { x: (cam.lon - S.net.lon) * S.net.kx, y: (S.net.lat - cam.lat) * S.net.ky } : { x: 0, y: 0 };
const toMetres = (px, py) => { const c = centre(); return { x: c.x + (px - W / 2) / cam.k, y: c.y + (py - H / 2) / cam.k }; };
function move(dx, dy) { const w = world(); cam.lon -= dx / w * 360; cam.lat = clamp(ilat(clamp(my(cam.lat) - dy / w, 0.02, 0.98)), -80, 80); moved(); }
function zoomAt(f, px = W / 2, py = H / 2) { const k = clamp(cam.k * f, 0.00006, 14), r = k / cam.k; if (r === 1) return; const dx = (px - W / 2) * (1 - r), dy = (py - H / 2) * (1 - r); cam.k = k; move(dx, dy); }
function fit() { const n = S.net; if (!n) return; let a = 1e9, b = 1e9, c = -1e9, d = -1e9; for (const e of n.edges) for (const s of [e.s0, (e.s0 + e.s1) / 2, e.s1]) { const p = e.line.at(s); a = Math.min(a, p.x); b = Math.min(b, p.y); c = Math.max(c, p.x); d = Math.max(d, p.y); }
  const top = innerWidth <= 820 ? 84 : 40, k = Math.min((W - 40) / (c - a), (H - top - 40) / (d - b)); const cx = (a + c) / 2, cy = (b + d) / 2 - (top - 20) / 2 / k; Object.assign(cam, { k: clamp(k, 0.1, 6), ...(({ lat, lon }) => ({ lat, lon }))(n.unproject(cx, cy)) }); moved(); }
function fly(p, k) { const from = { ...cam }, to = { ...S.net.unproject(p.x, p.y), k: k || Math.max(cam.k, 3) }, t0 = performance.now(), D = matchMedia('(prefers-reduced-motion:reduce)').matches ? 1 : 500; (function f(t) { const u = clamp((t - t0) / D, 0, 1), e = u * u * (3 - 2 * u); cam.lat = from.lat + (to.lat - from.lat) * e; cam.lon = from.lon + (to.lon - from.lon) * e; cam.k = from.k * (to.k / from.k) ** e; moved(); if (u < 1) requestAnimationFrame(f); })(t0); }

// some hosts (such as a private preview) block outside requests; say so and hide what cannot work there
document.addEventListener('securitypolicyviolation', e => { if (!/connect/.test(e.effectiveDirective) || S.shut) return; S.shut = true; note(() => t('This preview cannot reach the live map, so search is off here. The four examples below all work.')); $('q').disabled = $('find').querySelector('.go').disabled = true; for (const id of ['csv', 'ai', 'build', 'cross']) $(id).style.display = 'none'; });

let ground = null;
async function loadGround() {
  try {
    const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = 'vendor/maplibre-gl.css'; document.head.append(css);
    const M = await import('../vendor/maplibre-gl.mjs'), Map_ = M.Map || M.default.Map;
    ground = new Map_({ container: 'ground', style: 'https://tiles.openfreemap.org/styles/positron', interactive: false, attributionControl: false, center: [cam.lon, cam.lat], zoom: 14, fadeDuration: 0, maxZoom: 22 });
    ground.on('error', () => {}); ground.on('load', () => { $('ground').classList.add('on'); $('credit2').hidden = false; moved(); });
    syncGround();
  } catch { ground = null; }                              // no background map: the junction still works on a plain ground
}
const syncGround = () => ground && ground.jumpTo({ center: [cam.lon, cam.lat], zoom: Math.log2(world() / 512) });
function moved() { syncGround(); const c = centre(), far = !S.net || Math.hypot(c.x, c.y) > S.net.radius * 0.8 || cam.k < 0.12; $('build').hidden = !far || !$('busy').hidden; $('cross').hidden = $('build').hidden; $('build').textContent = t(cam.k < 0.12 ? 'Zoom in to build a junction' : 'Build the junction here'); $('build').disabled = cam.k < 0.12; }

function size() { const r = $('stage').getBoundingClientRect(); dpr = Math.min(2, devicePixelRatio || 1); W = r.width; H = r.height; cv.width = W * dpr; cv.height = H * dpr; if (ground) ground.resize(); moved(); }
let sized = false; const stageSize = new ResizeObserver(() => { const first = !sized; size(); if (first && S.net) fit(); sized = true; }); stageSize.observe($('stage'));

// ── Pointer, wheel, keys ──
const P = new Map(); let gest = null, tapAt = null;
const local = e => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
cv.addEventListener('pointerdown', e => { cv.setPointerCapture(e.pointerId); const p = local(e); P.set(e.pointerId, p); tapAt = P.size === 1 ? { ...p, t: e.timeStamp } : null; gest = null; cv.classList.add('drag'); });
cv.addEventListener('pointermove', e => {
  const p = local(e); if (!P.has(e.pointerId)) { if (e.pointerType === 'mouse') cv.classList.toggle('road', !!hit(p) || !!dot(p)); return; }
  const o = P.get(e.pointerId); P.set(e.pointerId, p); if (tapAt && Math.hypot(p.x - tapAt.x, p.y - tapAt.y) > 7) tapAt = null;
  if (P.size === 1) { if (!tapAt) move(p.x - o.x, p.y - o.y); }
  else if (P.size === 2) { const [a, b] = [...P.values()], q = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) }; if (gest) { move(q.x - gest.x, q.y - gest.y); zoomAt(q.d / gest.d, q.x, q.y); } gest = q; }
});
const lift = e => { const was = P.delete(e.pointerId); gest = null; if (!P.size) cv.classList.remove('drag'); if (was && tapAt && e.type === 'pointerup') tap(local(e)); tapAt = null; };
cv.addEventListener('pointerup', lift); cv.addEventListener('pointercancel', lift);
cv.addEventListener('wheel', e => { e.preventDefault(); const p = local(e); zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0016)), p.x, p.y); }, { passive: false });
cv.addEventListener('keydown', e => { const m = { ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] }[e.key]; if (m) { e.preventDefault(); move(...m); } else if (e.key === '+' || e.key === '=') zoomAt(1.3); else if (e.key === '-') zoomAt(1 / 1.3); else if (e.key === ' ') { e.preventDefault(); $('play').click(); } else if (e.key === 'Escape') pick(null); });
$('zin').onclick = () => zoomAt(1.5); $('zout').onclick = () => zoomAt(1 / 1.5); $('zfit').onclick = fit;

function hit(p) { if (!S.net) return null; const m = toMetres(p.x, p.y); let b = null, bd = Math.max(3, 14 / cam.k); for (const e of S.net.edges) { const q = e.line.near(m.x, m.y); if (q.s < e.s0 - 2 || q.s > e.s1 + 2) continue; const off = q.side > 0 ? q.d : -q.d, c = Math.max(0, e.lo - off, off - e.hi) + Math.abs(off - (e.lo + e.hi) / 2) * 0.01; if (c < bd) { bd = c; b = e; } } return b; }
const dots = () => { const n = S.net; if (!n || cam.k > 2.5) return []; return S.found.map(j => ({ j, x: (j.lon - n.lon) * n.kx, y: (n.lat - j.lat) * n.ky })).filter(d => Math.hypot(d.x, d.y) > n.radius * 0.9).map(d => ({ ...d, s: toScreen(d.x, d.y) })).filter(d => d.s.x > 0 && d.s.y > 0 && d.s.x < W && d.s.y < H); };
const dot = p => dots().find(d => Math.hypot(d.s.x - p.x, d.s.y - p.y) < 22);
function tap(p) { const d = dot(p); if (d) return load(d.j); const e = hit(p); pick(e && e !== S.pick ? e : null); }

// ── Building a junction ─────────────────────────────────────────────────────
const busy = k => { $('busy').hidden = !k; $('busyText').textContent = k ? t(k) : ''; moved(); };
const paint = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
const KIND = { interchange: 'Interchange', roundabout: 'Roundabout', junction: 'Junction' };
const netOpt = () => ({ lat: S.at.lat, lon: S.at.lon, radius: S.at.radius, left: S.left, edits: S.edits, ...S.netX });
const simOpt = () => ({ demand: S.demand, signals: S.signals, cycle: S.cycle, inflow: S.inflow });

function rebuild(keepView = true) {
  const net = buildNetwork(S.osm, netOpt());
  if (!net.sources.length) throw fail('No through roads here. Move to a bigger junction and try again.');
  S.net = net; S.art = toPaths(buildArt(net)); S.pick = null; $('road').hidden = true;
  let b = null; S.below = S.art.map(l => { const was = b; b = new Path2D(b || undefined); b.addPath(l.road); return was; });
  S.sim = new Sim(net, { ...simOpt(), poses: false }); for (const l of net.lanes) l.heat = 1;
  for (let i = 0; i < 120 / DT; i++) S.sim.step();                                             // start with traffic already on the road
  S.sim.o.poses = true; for (const c of S.sim.cars) { S.sim.pose(c); c.p0 = c.p1; } S.sim.reset(); acc = 0; S.hist = []; S.log = [];
  $('sigBox').hidden = !net.signals.length; S.lab = null; stopTests(); $('fixes').innerHTML = ''; $('ai').hidden = true;
  if (!keepView) fit(); else moved(); panel(true); showEdits(); remember();
}
async function load(j) {
  busy('Building the lanes'); await paint();
  const was = { at: S.at, edits: S.edits, inflow: S.inflow, netX: S.netX };
  try { S.at = { lat: j.lat, lon: j.lon, radius: j.radius }; S.edits = j.edits || {}; S.inflow = {}; S.netX = {}; rebuild(false); const nm = S.net.names.slice(0, 2); S.sign = { name: (j.names && j.names.length ? j.names : nm).join(' / '), kind: KIND[j.type] || 'Junction', place: S.place }; signUI(); busy(''); return true; }
  catch (e) { Object.assign(S, was); busy(''); note(e.say || e.message, true); return false; }
}
const signUI = () => { const s = S.sign; if (!s) return; $('signName').textContent = s.name || t('Unnamed junction'); $('signKind').textContent = [t(s.kind), s.place].filter(Boolean).join(', '); document.title = `${$('signName').textContent} · IntersectSim`; };
// takes text, or a function giving the text in the current language
const note = (say, bad) => { S.note = [say, bad]; $('findNote').textContent = typeof say === 'function' ? say() : say; $('findNote').style.color = bad ? 'var(--stop)' : ''; };

async function goTo(place, near) {                       // download, detect junctions, build the best one
  busy('Downloading the roads');
  try {
    const osm = await fetchRoads(place.lat, place.lon), found = findJunctions(osm, place.lat, place.lon);
    if (!found.length) throw fail('No junctions of any size here. Try a busier road nearby.');
    const reach = near ? 45 : 130, best = found.map(j => ({ j, v: Math.hypot(j.x, j.y) / reach - j.score / (near ? 25 : 12) })).sort((a, b) => a.v - b.v)[0].j;
    S.osm = osm; S.found = found; S.left = place.left; S.place = place.name; press('examples', null);
    if (await load(best)) note(() => t(found.length > 1 ? '{n} junctions found here. The blue dots on the map build the others.' : '1 junction found here.', { n: found.length }));
  } catch (e) { busy(''); note(e.say || e.message, true); }
}
$('find').onsubmit = async e => { e.preventDefault(); const q = $('q').value.trim(); if (!q) return; $('q').blur(); busy('Finding the place'); try { const p = await findPlace(q); Object.assign(cam, { lat: p.lat, lon: p.lon, k: 0.9 }); moved(); scrollTo({ top: 0, behavior: 'smooth' }); await goTo(p, !p.name); } catch (err) { busy(''); note(err.say || err.message, true); } };
$('build').onclick = async () => { const p = { lat: cam.lat, lon: cam.lon, name: '' }; busy('Downloading the roads'); p.left = await sideOfRoad(p.lat, p.lon); goTo(p, true); };

async function example(x) {
  busy('Building the lanes');
  try { const r = await fetch(`data/${x.file}.json`); if (!r.ok) throw 0; S.osm = await r.json(); } catch { busy(''); return note(() => t('That example did not load. Check your connection and try again.'), true); }
  S.found = findJunctions(S.osm, x.lat, x.lon); S.left = !!x.left; S.place = x.place;
  press('examples', x.file);
  await load({ type: x.type || 'junction', names: x.names, lat: x.lat, lon: x.lon, radius: x.r, edits: x.edits });
}
const press = (id, v) => { for (const b of $(id).querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.v === String(v))); };
$('examples').innerHTML = EXAMPLES.map(x => `<button type="button" data-v="${x.file}" ${x.file === 'palma' ? '' : `data-t="${x.name}"`}>${x.name}</button>`).join('');
$('examples').onclick = e => { const b = e.target.closest('button'); if (b) { example(EXAMPLES.find(x => x.file === b.dataset.v)); if (innerWidth <= 820) scrollTo({ top: 0, behavior: 'smooth' }); } };

// ── Tap a road to change it ─────────────────────────────────────────────────
function pick(e) { S.pick = e; card(); }
function card() {
  const e = S.pick, box = $('road'); if (!e) { box.hidden = true; return; }
  const src = S.sim.src.find(s => s.s.edge === e); box.hidden = false;
  box.innerHTML = `<button class="x" aria-label="${t('Close')}">×</button><h2></h2><p class="note" id="rNote"></p>
    <div class="line"><span>${t('Lanes this way')}</span><div class="step"><button data-a="less" aria-label="${t('One lane fewer')}" ${e.n < 2 ? 'disabled' : ''}>−</button><b>${e.n}</b><button data-a="more" aria-label="${t('One more lane')}" ${e.n > 7 ? 'disabled' : ''}>+</button></div></div>
    <div class="line"><span>${t('Speed limit')}</span><div class="step"><button data-a="slow" aria-label="${t('Lower the limit')}" ${e.speed < 7 ? 'disabled' : ''}>−</button><b>${Math.round(e.speed * 3.6)} km/h</b><button data-a="fast" aria-label="${t('Raise the limit')}" ${e.speed > 36 ? 'disabled' : ''}>+</button></div></div>
    ${src ? `<div class="line"><label for="inflow" style="font-weight:400;font-size:16px">${t('Vehicles an hour in')}</label><input id="inflow" type="number" min="0" max="12000" step="10" inputmode="numeric" value="${Math.round(S.sim.rate(src) * 3600)}"></div>` : ''}
    <div class="row"><button data-a="close">${t('Close road')}</button>${touched(e) ? `<button data-a="undo">${t('Undo changes')}</button>` : ''}</div>`;
  box.querySelector('h2').textContent = label(e); cardNote();
  if (src) box.querySelector('#inflow').onchange = v => { const n = clamp(+v.target.value || 0, 0, 12000); S.inflow[src.key] = n; S.sim.o.inflow = S.inflow; src.next = S.sim.t + S.sim.gap(src); S.sim.reset(); S.hist = []; panel(true); showEdits(); };
}
const touched = e => e.ways.some(w => S.edits[w]);
function cardNote() { const e = S.pick; if (!e || !$('rNote')) return; let v = 0, n = 0; for (const l of e.lanes) for (const c of l.veh) { v += c.v; n++; } $('rNote').textContent = n ? t(n > 1 ? '{n} vehicles on it now, averaging {v} km/h' : '1 vehicle on it now, averaging {v} km/h', { n, v: Math.round(v / n * 3.6) }) : t('Empty at the moment'); }
$('road').onclick = ev => {
  const b = ev.target.closest('button'); if (!b) return; if (b.className === 'x') return pick(null);
  const e = S.pick, a = b.dataset.a, set = f => { for (const w of e.ways) { S.edits[w] = { ...(S.edits[w] || {}) }; f(S.edits[w]); } }, p = mid(e), ways = e.ways, before = JSON.stringify(S.edits);
  if (a === 'more') set(q => q.lanes = (q.lanes || 0) + 1); else if (a === 'less') set(q => q.lanes = (q.lanes || 0) - 1);
  else if (a === 'slow' || a === 'fast') { const s = Math.round(e.speed * 0.36) * 10 + (a === 'fast' ? 10 : -10); set(q => q.speed = clamp(s, 20, 140)); }
  else if (a === 'close') set(q => q.closed = true); else if (a === 'undo') for (const w of ways) delete S.edits[w];
  try { rebuild(); } catch (err) { S.edits = JSON.parse(before); rebuild(); note(err.say || err.message, true); }
  if (a !== 'close') { const q = S.net.edges.filter(k => k.ways.some(w => ways.includes(w))).map(k => ({ k, d: Math.hypot(mid(k).x - p.x, mid(k).y - p.y) })).sort((x, y) => x.d - y.d)[0]; if (q) pick(q.k); }
};
function showEdits() { const n = new Set(Object.keys(S.edits).filter(k => S.edits[k].lanes || S.edits[k].speed || S.edits[k].closed)).size + Object.keys(S.netX).length + Object.keys(S.inflow).length; $('edits').hidden = !n; if (n) { $('edits').innerHTML = `${t('You have changed this junction.')} <button>${t('Put it back as it is')}</button>`; $('edits').firstElementChild.onclick = () => { S.edits = {}; S.netX = {}; S.inflow = {}; rebuild(); }; } }

// ── Controls ────────────────────────────────────────────────────────────────
const demUI = () => { $('dem').value = Math.round(S.demand * 100); $('demOut').textContent = S.sim ? t('about {n} vehicles an hour', { n: fmt(Math.round(S.sim.demandPerHour() / 50) * 50) }) : ''; press('demSet', Math.round(S.demand * 100)); };
const fresh = () => { S.sim.reset(); S.hist = []; };
$('dem').oninput = e => { S.demand = e.target.value / 100; S.sim.setDemand(S.demand); demUI(); };
$('dem').onchange = () => { fresh(); remember(); };
$('demSet').onclick = e => { const b = e.target.closest('button'); if (!b) return; S.demand = b.dataset.v / 100; S.sim.setDemand(S.demand); demUI(); fresh(); };
$('speed').onclick = e => { const b = e.target.closest('button'); if (b) { S.rate = +b.dataset.v; press('speed', S.rate); } };
const playUI = () => $('play').textContent = t(S.playing ? 'Pause' : 'Play');
$('play').onclick = () => { S.playing = !S.playing; playUI(); };
const sigUI = () => { press('sig', S.signals); $('cycBox').hidden = S.signals !== 'fixed'; $('cyc').value = S.cycle; $('cycOut').textContent = t('{n} seconds', { n: S.cycle }); };
$('sig').onclick = e => { const b = e.target.closest('button'); if (!b) return; S.signals = S.sim.o.signals = b.dataset.v; sigUI(); fresh(); };
$('cyc').oninput = e => { S.cycle = S.sim.o.cycle = +e.target.value; sigUI(); }; $('cyc').onchange = fresh;
$('heat').onchange = e => S.heat = e.target.checked;

function panel(force) {
  const s = S.sim.stats(); if (force) { demUI(); sigUI(); press('speed', S.rate); }
  $('mDelay').textContent = s.T < 5 && !force ? $('mDelay').textContent : s.delay < 10 ? one(s.delay) : fmt(s.delay); $('mFlow').textContent = fmt(s.T > 20 ? s.perHour : S.sim.demandPerHour()); $('mSpeed').textContent = `${Math.round(s.speed)} km/h`; $('mStop').textContent = fmt(s.stop + s.queue);
  const es = S.net.edges.filter(e => e.delay > 0).map(e => ({ e, d: e.delay })).sort((a, b) => b.d - a.d).slice(0, 3), tot = S.net.edges.reduce((k, e) => k + e.delay, 0) || 1;
  if (s.T > 15 && tot > 20) { const ol = $('worst'); if (ol.querySelector('.note')) ol.innerHTML = ''; while (ol.children.length < es.length) { const li = document.createElement('li'); li.innerHTML = '<button><b style="font-weight:600"></b><span></span><i></i></button>'; ol.append(li); } while (ol.children.length > es.length) ol.lastChild.remove();
    es.forEach(({ e, d }, i) => { const b = ol.children[i].firstChild, p = d / tot * 100; b.children[0].textContent = label(e); b.children[1].textContent = `${Math.round(p)}${lang === 'es' ? '\u00a0' : ''}%`; b.children[2].style.width = `${p}%`; b.onclick = () => { fly(mid(e), clamp(W / Math.max(120, e.len * 1.6), 0.8, 5)); pick(e); if (innerWidth <= 820) scrollTo({ top: 0, behavior: 'smooth' }); }; }); }
  else if (force || !$('worst').children.length) $('worst').innerHTML = `<li class="note">${t('Measuring. This fills in after a few seconds.')}</li>`;
  cardNote(); spark();
}
function spark() { const c = $('spark'), w = c.clientWidth, h = 52; if (!w) return; if (c.width !== w * dpr) { c.width = w * dpr; c.height = h * dpr; } const x = c.getContext('2d'); x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, w, h); const v = S.hist.slice(-80); if (v.length < 2) return; const m = Math.max(12, ...v); x.beginPath(); v.forEach((q, i) => x.lineTo(i / (v.length - 1) * (w - 4) + 1, h - 3 - q / m * (h - 10))); x.strokeStyle = '#0a4c96'; x.lineWidth = 2; x.stroke(); x.lineTo(w - 3, h); x.lineTo(1, h); x.fillStyle = 'rgba(10,76,150,.1)'; x.fill(); }

// ── Test fixes ──────────────────────────────────────────────────────────────
// S.lab holds the run in progress or the last one: {total, n, base, res, failed}
function stopTests() { if (S.worker) { S.worker.terminate(); S.worker = null; } testUI(); }
function testUI() { const L = S.lab; $('test').textContent = S.worker ? t('Stop ({n} of {m})', { n: L.n, m: L.total }) : t(L && L.done ? 'Test again' : 'Test fixes'); }
$('test').onclick = () => {
  if (S.worker) return stopTests();
  const net = netOpt(), sim = simOpt(), list = ideas(S.net, net, sim), L = S.lab = { total: list.length + 1, n: 0, base: null, res: [], done: false }; $('fixes').innerHTML = ''; $('ai').hidden = true; $('aiOut').textContent = '';
  S.worker = new Worker(new URL('./lab-worker.js', import.meta.url), { type: 'module' }); testUI();
  S.worker.onerror = () => { L.failed = true; stopTests(); fixesUI(); };
  S.worker.onmessage = ({ data: m }) => {
    if (m.done) { L.done = true; stopTests(); $('ai').hidden = false; return; }
    L.n++; testUI(); if (m.i < 0) L.base = m.r; else if (!m.r.error) L.res.push({ ...list[m.i], ...m.r }); fixesUI();
  };
  S.worker.postMessage({ osm: S.osm, net, sim, list: list.map(q => ({ net: q.net, sim: q.sim })) });
};
function fixesUI() {
  const L = S.lab, ol = $('fixes'); if (!L) return; if (L.failed) { ol.innerHTML = `<li class="note">${t('The tests could not run in this browser.')}</li>`; return; } if (!L.base) return;
  const base = L.base, secs = v => v < 10 ? one(v) : fmt(v); L.res.sort((a, b) => a.delay - b.delay);
  ol.innerHTML = `<li><span>${t('As it is now')}<br><small>${t('{n} vehicles an hour get through, averaged over 8 minutes', { n: fmt(base.perHour) })}</small></span><b>${secs(base.delay)} s</b></li>`;
  for (const r of L.res) {
    const { diff: d, real } = compare(base, r), li = document.createElement('li'), pc = Math.round(Math.abs(d) / Math.max(base.delay, 0.1) * 100);
    li.innerHTML = `<span></span><b class="${real ? d < 0 ? 'down' : 'up' : 'same'}">${real ? `${d < 0 ? '−' : '+'}${secs(Math.abs(d))} s` : t('no real change')}</b>`; const sp = li.firstChild; sp.textContent = r.say();
    if (real) { const sm = document.createElement('small'); sm.textContent = d < 0 ? t('{n}% less delay', { n: pc }) : pc > 300 ? t('Far more delay') : t('{n}% more delay', { n: pc }); sp.append(document.createElement('br'), sm); }
    if (real && d < 0 && !r.ref) { const b = document.createElement('button'); b.textContent = t('Apply it'); b.onclick = () => { if (r.net && r.net.edits) S.edits = r.net.edits; if (r.net) { const { edits, ...x } = r.net; S.netX = { ...S.netX, ...x }; } if (r.sim) { if (r.sim.signals) S.signals = r.sim.signals; if (r.sim.cycle) S.cycle = r.sim.cycle; } rebuild(); if (r.at) fly(r.at, 2.5); if (innerWidth <= 820) scrollTo({ top: 0, behavior: 'smooth' }); }; li.append(b); }
    ol.append(li);
  }
}
$('ask').onclick = async () => {
  const k = $('key').value.trim(), out = $('aiOut'); if (!k) { out.textContent = t('Paste your API key first.'); return; } $('ask').disabled = true; out.textContent = t('Writing…');
  const R = S.lab, facts = { junction: $('signName').textContent, kind: $('signKind').textContent, trafficPerHour: Math.round(S.sim.demandPerHour()), secondsLostPerVehicleNow: +R.base.delay.toFixed(1), options: R.res.map(r => ({ change: r.say(), secondsLostPerVehicle: +r.delay.toFixed(1), vehiclesPerHour: Math.round(r.perHour) })) };
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': k, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' }, body: JSON.stringify({ model: MODEL, max_tokens: 700, messages: [{ role: 'user', content: `Write a short plain-English note (under 180 words, no headings, no markdown) for a town planner about this junction simulation.${lang === 'es' ? ' Write it in Spanish (Spain).' : ''} Use only these measured results. Say which change to look at first and why, what made things worse, and that volumes are estimates that need a real traffic count.\n\n${JSON.stringify(facts)}` }] }) });
    const d = await r.json(); out.textContent = r.ok ? d.content.map(c => c.text || '').join('') : r.status === 401 ? t('That API key was not accepted.') : (d.error && d.error.message) || t('Claude did not answer. Try again.');
  } catch { out.textContent = t('Could not reach Claude from this page.'); } $('ask').disabled = false;
};

// ── Language ────────────────────────────────────────────────────────────────
function langUI() {
  paintPage(); press('lang', lang); $('share').textContent = t('Copy link'); playUI(); testUI(); sigUI(); demUI(); moved(); signUI();
  if (S.note) note(...S.note); else $('findNote').textContent = t('Paste a Google Maps link, or move the map and build what you see.');
  if (!S.sign) $('signName').textContent = t('Loading');
  if (!S.sim) return; $('worst').innerHTML = ''; panel(true); showEdits(); fixesUI(); if (S.pick) card();
}
$('lang').onclick = e => { const b = e.target.closest('button'); if (b && b.dataset.v !== lang) { setLang(b.dataset.v); langUI(); } };

// ── Link and data ───────────────────────────────────────────────────────────
const own = () => /^https?:$/.test(location.protocol) && self === top;
const pack = () => { const e = Object.entries(S.edits).map(([w, q]) => `${w}.${q.lanes || 0}.${q.speed || 0}.${q.closed ? 1 : 0}`).join('_'); return `at=${S.at.lat.toFixed(6)},${S.at.lon.toFixed(6)},${Math.round(S.at.radius)},${S.left ? 1 : 0}&t=${Math.round(S.demand * 100)}${e ? `&e=${e}` : ''}`; };
const remember = () => { if (own() && S.at) try { history.replaceState(null, '', `?${pack()}`); } catch { /* not allowed here */ } };
$('share').onclick = async () => { remember(); try { await navigator.clipboard.writeText(own() ? location.href : `https://intersect-sim-production.up.railway.app/?${pack()}`); $('share').textContent = t('Link copied'); } catch { $('share').textContent = t('Copy the address bar'); } setTimeout(() => $('share').textContent = t('Copy link'), 2500); };
$('csv').onclick = () => { const rows = [['second', 'vehicles', 'flowing', 'slowing', 'standing', 'waiting_to_enter', 'average_kmh', 'delay_s_per_vehicle', 'vehicles_per_hour'], ...S.log]; const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([rows.map(r => r.join(',')).join('\n')], { type: 'text/csv' })); a.download = 'intersectsim.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); };

// ── Drawing ─────────────────────────────────────────────────────────────────
const rr = (x, y, w, h, r) => { g.beginPath(); g.roundRect ? g.roundRect(x, y, w, h, r) : g.rect(x, y, w, h); };
function car(c, f) {
  const p = c.p0, q = c.p1; let da = q.a - p.a; if (da > Math.PI) da -= 2 * Math.PI; if (da < -Math.PI) da += 2 * Math.PI;
  const jump = Math.hypot(q.x - p.x, q.y - p.y) > 9, x = jump ? q.x : p.x + (q.x - p.x) * f, y = jump ? q.y : p.y + (q.y - p.y) * f, a = p.a + da * f, k = cam.k, L = Math.max(c.len, 6 / k), B = Math.max(c.w, 3.1 / k);
  g.save(); g.translate(x, y); g.rotate(a);
  if (k < 1.6) { g.fillStyle = k < 0.9 ? '#fff' : c.col; g.fillRect(-L / 2, -B / 2, L, B); if (c.brake && k > 0.8) { g.fillStyle = '#ff4a3d'; g.fillRect(-L / 2, -B / 2, L * 0.2, B); } g.restore(); return; }
  g.fillStyle = 'rgba(10,15,22,.28)'; rr(-L / 2 + 0.15, -B / 2 + 0.25, L, B, 0.5); g.fill();
  if (c.truck) { g.fillStyle = c.col; rr(-L / 2, -B / 2, L - 2.6, B, 0.15); g.fill(); g.fillStyle = '#3f6d9c'; rr(L / 2 - 2.35, -B / 2 + 0.1, 2.35, B - 0.2, 0.35); g.fill(); g.fillStyle = '#1e2a35'; g.fillRect(L / 2 - 0.95, -B / 2 + 0.25, 0.55, B - 0.5); }
  else { g.fillStyle = c.col; rr(-L / 2, -B / 2, L, B, c.van ? 0.35 : 0.6); g.fill(); g.fillStyle = 'rgba(22,32,42,.82)'; const n = c.van ? L * 0.3 : L * 0.2; rr(n - 0.35, -B / 2 + 0.2, 0.75, B - 0.4, 0.2); g.fill(); if (!c.van) { rr(-L * 0.36, -B / 2 + 0.25, 0.5, B - 0.5, 0.2); g.fill(); g.fillStyle = 'rgba(255,255,255,.16)'; g.fillRect(-L * 0.22, -B / 2 + 0.22, L * 0.34, B - 0.44); } }
  if (c.brake) { g.fillStyle = '#ff3b30'; g.fillRect(-L / 2 - 0.05, -B / 2 + 0.12, 0.28, 0.5); g.fillRect(-L / 2 - 0.05, B / 2 - 0.62, 0.28, 0.5); }
  g.restore();
}
const lineOf = l => l.path || (l.path = (() => { const P = new Path2D(); for (let i = 0; i < l.line.n; i++) i ? P.lineTo(l.line.x[i], l.line.y[i]) : P.moveTo(l.line.x[i], l.line.y[i]); return P; })());
function draw(f) {
  g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H); const n = S.net; if (!n) return; const c = centre(), k = cam.k;
  const M = () => g.setTransform(k * dpr, 0, 0, k * dpr, (W / 2 - c.x * k) * dpr, (H / 2 - c.y * k) * dpr); M();
  const z = new Map(); for (const v of S.sim.cars) { if (!z.has(v.p1.z)) z.set(v.p1.z, []); z.get(v.p1.z).push(v); }
  const m0 = toMetres(-40, -40), m1 = toMetres(W + 40, H + 40); let drawn = new Set();
  S.art.forEach((L, i) => {
    drawLevel(g, L, k, THEME, S.below[i]);
    if (S.heat) { g.lineCap = 'butt'; for (const l of n.lanes) if (l.heat < 0.55 && (l.conn ? l.z : l.edge.zs[0].z) === L.z) { g.strokeStyle = l.heat < 0.28 ? `rgba(214,48,40,${0.62 - l.heat})` : `rgba(245,166,0,${0.75 - l.heat})`; g.lineWidth = l.conn ? 2.6 : l.edge.w * 0.94; g.setLineDash([l.hb - l.ha, 1e5]); g.lineDashOffset = -l.ha; g.stroke(lineOf(l)); } g.setLineDash([]); g.lineDashOffset = 0; }
    if (S.pick && S.pick.zs[0].z === L.z) { const e = S.pick, P = new Path2D(), a = e.line.slice(e.s0, e.s1, e.lo), b = e.line.slice(e.s0, e.s1, e.hi).reverse(); [...a, ...b].forEach((p, j) => j ? P.lineTo(p.x, p.y) : P.moveTo(p.x, p.y)); P.closePath(); g.strokeStyle = '#f5b800'; g.lineWidth = Math.max(0.6, 3 / k); g.stroke(P); g.fillStyle = 'rgba(245,184,0,.22)'; g.fill(P); }
    for (const s of n.signals) for (const st of s.stages) for (const e of st.edges) if (e.zs[e.zs.length - 1].z === L.z) { const q = S.sim.light(e); if (q === 'none') continue; const a = e.line.pt(e.s1 - 0.5, e.lo + 0.2), b = e.line.pt(e.s1 - 0.5, e.hi - 0.2); g.strokeStyle = q === 'g' ? '#1fb866' : q === 'a' ? '#ffb000' : '#f03a2e'; g.lineWidth = Math.max(1, 3.4 / k); g.lineCap = 'round'; g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke(); }
    for (const v of z.get(L.z) || []) if (v.p1.x > m0.x && v.p1.x < m1.x && v.p1.y > m0.y && v.p1.y < m1.y) car(v, f); drawn.add(L.z);
  });
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  for (const d of dots()) { g.beginPath(); g.arc(d.s.x, d.s.y, 9, 0, 7); g.fillStyle = '#0a4c96'; g.fill(); g.lineWidth = 3; g.strokeStyle = '#fff'; g.stroke(); }
}
let last = 0, acc = 0, tick = 0;
function frame(t) {
  requestAnimationFrame(frame); const dt = Math.min(0.1, (t - last) / 1000 || 0); last = t; if (!S.sim || !W) return;
  if (S.playing && $('busy').hidden) {
    acc += dt * S.rate; let n = 0; const t0 = performance.now(); while (acc >= DT && n++ < 12) { S.sim.step(); acc -= DT; if (performance.now() - t0 > 24) { acc = 0; break; } } if (acc >= DT) acc = 0;
    tick += dt; if (tick > 0.5) {
      tick = 0; for (const l of S.net.lanes) { let m = 0, k = 0, a = 1e9, b = 0; for (const c of l.veh) { const q = c.v / Math.max(3, l.v[l.line.idx(clamp(c.s, 0, l.len))]); if (q < 0.55) { m += q; k++; a = Math.min(a, c.s - c.len - 3); b = Math.max(b, c.s + 2); } }
        const on = k > (l.conn ? 0 : 1); l.heat += ((on ? m / k : 1) - l.heat) * 0.3; if (on) { l.ha = Math.max(0, a); l.hb = Math.min(l.len, b); } }
      const s = S.sim.stats(); S.hist.push(s.T < 5 ? 0 : s.delay); if (S.hist.length > 400) S.hist.shift(); S.log.push([S.sim.t.toFixed(0), s.n, s.flow, s.slow, s.stop, s.queue, s.speed.toFixed(1), s.delay.toFixed(1), Math.round(s.perHour)]); if (S.log.length > 20000) S.log.shift(); panel();
    }
  }
  draw(S.playing ? clamp(acc / DT, 0, 1) : 1);
}

// ── Start ───────────────────────────────────────────────────────────────────
(async () => {
  if (innerHeight < 640) document.body.classList.add('short'); langUI();
  const u = new URLSearchParams(location.search), at = (u.get('at') || '').split(',').map(Number); requestAnimationFrame(frame); loadGround();
  if (at.length >= 3 && at.every(isFinite)) {
    if (u.get('t')) S.demand = clamp(+u.get('t') / 100 || 0.55, 0.05, 1.5); const edits = {}; for (const s of (u.get('e') || '').split('_')) { const q = s.split('.'); if (/^\d+[fb]$/.test(q[0])) edits[q[0]] = { ...(+q[1] ? { lanes: +q[1] } : {}), ...(+q[2] ? { speed: +q[2] } : {}), ...(+q[3] ? { closed: true } : {}) }; }
    const x = EXAMPLES.find(x => Math.hypot((x.lat - at[0]) * 111000, (x.lon - at[1]) * 80000) < 60); if (x) return example({ ...x, edits });
    Object.assign(cam, { lat: at[0], lon: at[1], k: 0.9 }); busy('Downloading the roads');
    try { S.osm = await fetchRoads(at[0], at[1]); S.left = at[3] === 1; S.found = findJunctions(S.osm, at[0], at[1]); const j = S.found.map(j => ({ j, d: Math.hypot(j.x, j.y) })).sort((a, b) => a.d - b.d)[0]; if (await load({ type: j && j.d < 200 ? j.j.type : 'junction', names: j && j.d < 200 ? j.j.names : null, lat: at[0], lon: at[1], radius: clamp(at[2], 120, AREA), edits })) return; } catch (e) { note(e.say || e.message, true); }
  }
  await example(EXAMPLES[0]);
})();
if (/[?&]debug/.test(location.search)) window.S = S;

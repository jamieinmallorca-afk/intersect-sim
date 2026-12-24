// Drives ten minutes of traffic through each example and fails if it stops flowing.
import fs from 'node:fs';
import { buildNetwork } from '../js/network.js';
import { Sim, DT } from '../js/sim.js';

const CASES = [['palma', 39.588919, 2.665804, 520, false], ['leeds', 53.798637, -1.536029, 250, true], ['scottsdale', 33.630631, -111.890409, 330, false], ['sale-a56', 53.445959, -2.3069, 200, true]];
let bad = 0;
for (const [f, lat, lon, radius, left] of CASES) for (const demand of [0.55, 0.85]) {
  const osm = JSON.parse(fs.readFileSync(new URL(`../data/${f}.json`, import.meta.url))), s = new Sim(buildNetwork(osm, { lat, lon, radius, left }), { demand });
  for (let i = 0; i < 120 / DT; i++) s.step(); s.reset(); let off = 0;
  for (let i = 0; i < 600 / DT; i++) { s.step(); for (const c of s.cars) if (!isFinite(c.s) || c.s < 0 || c.s > c.lane.len + 0.01 || Math.hypot(c.p1.x, c.p1.y) > radius + 30) off++; }
  const r = s.stats(), want = s.demandPerHour(), ok = !off && s.removed === 0 && r.perHour > want * (demand < 0.6 ? 0.85 : 0.6); if (!ok) bad++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${f.padEnd(11)} demand ${Math.round(want)}/h, through ${Math.round(r.perHour)}/h, ${r.delay.toFixed(1)} s lost each, off-road ${off}, stuck ${s.removed}`);
}
process.exit(bad ? 1 : 0);

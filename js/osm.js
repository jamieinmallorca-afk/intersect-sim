// osm.js: finding places and downloading road data. OpenStreetMap, no key needed.
import { drivesLeft } from './network.js';
import { fail, lang } from './i18n.js';

// private.coffee allows use in any project; overpass-api.de asks apps to go easy, so it is only the backup.
const SERVERS = ['https://overpass.private.coffee/api/interpreter', 'https://overpass-api.de/api/interpreter'];
const PLACES = 'https://nominatim.openstreetmap.org';
export const AREA = 900;                         // metres of road data to fetch around a point

const timed = (ms, outer) => { const c = new AbortController(), t = setTimeout(() => c.abort(), ms); if (outer) outer.addEventListener('abort', () => c.abort()); return [c.signal, () => clearTimeout(t)]; };

export function readCoords(q) {
  const num = (a, b) => { a = +a; b = +b; return Math.abs(a) <= 90 && Math.abs(b) <= 180 ? { lat: a, lon: b } : null; };
  let m = /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/.exec(q) || /@(-?\d+\.\d+),(-?\d+\.\d+)/.exec(q) || /[?&](?:q|ll|query|center)=(-?\d+\.\d+)(?:,|%2C)(-?\d+\.\d+)/.exec(q) || /#map=\d+\/(-?\d+\.\d+)\/(-?\d+\.\d+)/.exec(q) || /^\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*$/.exec(q);
  if (m) return num(m[1], m[2]);
  m = /(\d+)°\s*(\d+)['′]\s*([\d.]+)["″]?\s*([NS])[\s,]+(\d+)°\s*(\d+)['′]\s*([\d.]+)["″]?\s*([EW])/i.exec(q);
  return m ? num((+m[1] + m[2] / 60 + m[3] / 3600) * (/s/i.test(m[4]) ? -1 : 1), (+m[5] + m[6] / 60 + m[7] / 3600) * (/w/i.test(m[8]) ? -1 : 1)) : null;
}

export async function findPlace(q) {
  const c = readCoords(q); if (c) return { ...c, name: '', left: await sideOfRoad(c.lat, c.lon) };
  if (/^https?:/.test(q.trim())) throw fail('That link has no coordinates in it. Open it, then copy the full address from the browser bar.');
  const plain = q.replace(/\b(junction|intersection|interchange|crossroads|roundabout|cruce|intersecci[oó]n|rotonda|nudo|enlace|glorieta)\b/gi, ' ').replace(/\s+/g, ' ').trim();
  const tries = [...new Set([q.trim(), plain, plain.replace(/\s*(&|\/|\band\b|\by\b)\s*/gi, ', '), plain.split(/\s*(?:&|\/|\band\b)\s*/i)[0]])].filter(Boolean);
  for (const t of tries) {
    const [signal, done] = timed(10000); let r;
    try { r = await fetch(`${PLACES}/search?format=jsonv2&limit=1&addressdetails=1&accept-language=${lang}&q=${encodeURIComponent(t)}`, { signal }); } catch { throw fail('Could not reach the place search. Check your connection and try again.'); } finally { done(); }
    if (!r.ok) throw fail('The place search is busy. Try again in a moment.');
    const d = await r.json(); if (d.length) { const a = d[0].address || {}; return { lat: +d[0].lat, lon: +d[0].lon, name: a.city || a.town || a.village || a.municipality || a.county || '', left: drivesLeft(a.country_code) }; }
    await new Promise(k => setTimeout(k, 1100));       // the service asks for at most one request a second
  }
  throw fail('Nothing found for "{q}". Try a street and town, or paste a Google Maps link.', { q });
}

const BOX = [[49.9, 61, -11, 1.4], [-48, -10, 112, 180], [24, 46, 128.5, 146], [6, 35, 68, 90], [-35, -22, 16.5, 33], [5.6, 20.4, 97.4, 105.5], [-11, 7.4, 95, 141], [34.5, 35.7, 32.2, 34.6], [35.7, 36.1, 14.1, 14.6], [22.1, 22.6, 113.8, 114.5]];
export async function sideOfRoad(lat, lon) {
  const [signal, done] = timed(5000);
  try { const r = await fetch(`${PLACES}/reverse?format=jsonv2&zoom=3&lat=${lat}&lon=${lon}`, { signal }); if (r.ok) { const d = await r.json(); if (d.address) return drivesLeft(d.address.country_code); } } catch { /* fall through to the rough map */ } finally { done(); }
  return BOX.some(b => lat > b[0] && lat < b[1] && lon > b[2] && lon < b[3]);
}

const key = (lat, lon) => `https://osm.local/${lat.toFixed(3)},${lon.toFixed(3)}`;
export async function fetchRoads(lat, lon) {
  let box = null; try { box = await caches.open('intersectsim-roads-1'); const hit = await box.match(key(lat, lon)); if (hit && Date.now() - +hit.headers.get('x-at') < 30 * 864e5) return await hit.json(); } catch { box = null; }
  const q = `[out:json][timeout:25];way[highway~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street)(_link)?$"](around:${AREA},${lat.toFixed(6)},${lon.toFixed(6)})->.w;(.w;node(w.w););out body;rel(bw.w)[type=restriction];out body;`;
  let last = '';
  for (const s of SERVERS) {
    const [signal, done] = timed(28000);
    try {
      const r = await fetch(s, { method: 'POST', body: new URLSearchParams({ data: q }), signal }); if (!r.ok) { last = `HTTP ${r.status}`; continue; }
      const d = await r.json(); if (!d.elements) { last = 'empty reply'; continue; }
      if (/runtime error/i.test(d.remark || '')) { last = 'timed out'; continue; }
      if (box && d.elements.length) box.put(key(lat, lon), new Response(JSON.stringify(d), { headers: { 'x-at': String(Date.now()) } })).catch(() => {});
      return d;
    } catch (e) { last = e.name === 'AbortError' ? 'timed out' : 'no connection'; } finally { done(); }
  }
  throw fail('The free road-data service did not answer ({why}). It gets busy; wait a minute and try again.', { why: last });
}

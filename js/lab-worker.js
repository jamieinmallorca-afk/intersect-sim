import { measure } from './lab.js';
onmessage = ({ data: { osm, net, sim, list } }) => {
  postMessage({ i: -1, r: measure(osm, net, sim) });
  list.forEach((v, i) => { let r = null; try { r = measure(osm, { ...net, ...v.net }, { ...sim, ...v.sim }); } catch (e) { r = { error: String(e) }; } postMessage({ i, r }); });
  postMessage({ done: true });
};

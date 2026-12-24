# IntersectSim

Pick any junction in the world. IntersectSim builds its lanes from map data, runs traffic through it, and measures which changes cut delay.

Live: https://intersect-sim-production.up.railway.app

## Using it

- **Find a junction** by name, by pasting a Google Maps link, or by moving the map and pressing *Build the junction here*. Blue dots mark other junctions nearby.
- **Tap a road** to change its lanes or speed limit, close it, or (where traffic enters) type in a real count.
- **Test fixes** runs a list of changes through the same traffic and ranks them by seconds lost per vehicle.
- **Copy link** shares the junction with your changes.
- **EN / ES** switches between English and Spanish. The page starts in the browser's language and remembers the choice; `?lang=es` opens it in Spanish.

No account or API key is needed. An Anthropic key is only used if you ask Claude to write up the test results; it goes straight from the browser to Anthropic and is never stored.

## How it works

| File | Job |
|---|---|
| `js/osm.js` | Place search (Nominatim) and road download (Overpass), cached for 30 days |
| `js/network.js` | OpenStreetMap roads to a lane network |
| `js/sim.js` | The traffic model. No page code, so it also runs headless |
| `js/art.js` | Road surface and markings |
| `js/lab.js`, `js/lab-worker.js` | Test fixes, off the main thread |
| `js/app.js` | The page |
| `js/i18n.js` | Spanish text. The English text is the key |
| `data/` | Example junctions, so the page always opens with something |
| `vendor/` | MapLibre GL JS (BSD-3) and the Overpass font (OFL) |

**The network.** Roads are split where they meet, nodes that belong to one junction are joined, each arm is trimmed back to the edge of the junction, missing merge lanes are added, and every lane is connected to the lanes it can legally reach. Turn lanes, turn bans, bridges, roundabouts and signals come from the map tags. This follows the approach of SUMO's `netconvert` and A/B Street's `osm2streets`.

**The traffic.** Intelligent Driver Model car following, MOBIL lane changes, time-gap acceptance at junctions, adaptive or fixed signals.

**Limits.** Traffic volumes are estimated from road type unless you type in a count. Signal stages are worked out from the layout, not taken from the real controller. Pedestrians, buses and trams are not simulated. Treat results as a way to compare options, not as a design.

## Run and check

```bash
npx serve .      # then open http://localhost:3000
npm test         # drives traffic through every example and checks it flows
```

Road data © OpenStreetMap contributors, ODbL. Code MIT.

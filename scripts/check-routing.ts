// Live check of the routing service used by drive-time alerts (run in CI's
// dry-run job; the dev container can't reach it). Prints raw responses so
// field names and ferry routing can be checked.
import { VALHALLA_URL, valhallaRouter } from '../src/lib/routing';

const seattle = { lat: 47.6062, lng: -122.3321 };
const places = {
  // Water off Lime Kiln Point, San Juan Island (ferry from Anacortes).
  limeKilnWater: { lat: 48.5157, lng: -123.1545 },
  // Friday Harbor town street (ferry).
  fridayHarbor: { lat: 48.5343, lng: -123.0171 },
  // Bainbridge Island, Winslow (ferry from Seattle, or the long way round by bridge).
  winslow: { lat: 47.6262, lng: -122.5212 },
  // Water off Alki Point, Seattle (road).
  alkiWater: { lat: 47.5763, lng: -122.4244 },
  // Mid Admiralty Inlet: nothing within 1.5 km.
  midSound: { lat: 47.9, lng: -122.62 },
};

async function raw(path: string, body: unknown) {
  const res = await fetch(`${VALHALLA_URL}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const text = await res.text();
  console.log(path, res.status, text.slice(0, 1200));
  return text;
}

const r = valhallaRouter();
const names = Object.keys(places) as (keyof typeof places)[];
const snapped = await r.snap(names.map((n) => places[n]), 1500);
names.forEach((n, i) => console.log('snap', n, JSON.stringify(snapped[i])));

const targets = names.map((n, i) => (n === 'fridayHarbor' || n === 'winslow' ? places[n] : snapped[i])).filter((p): p is NonNullable<typeof p> => !!p);
console.log('legs', JSON.stringify(await r.fromOrigin(seattle, targets)));

// Turn-by-turn route to Lime Kiln, to see whether the ferry is used.
const lk = snapped[0];
if (lk) {
  const text = await raw('/route', {
    costing: 'auto',
    units: 'kilometers',
    locations: [
      { lat: seattle.lat, lon: seattle.lng },
      { lat: lk.lat, lon: lk.lng },
    ],
    directions_type: 'none',
  });
  try {
    const j = JSON.parse(text);
    console.log('route summary', JSON.stringify(j?.trip?.summary), 'has_ferry', j?.trip?.summary?.has_ferry);
  } catch {
    /* printed above */
  }
}

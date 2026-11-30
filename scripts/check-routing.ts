// Live check of the routing service used by drive-time alerts (run in CI's
// dry-run job; the dev container can't reach it). Prints raw responses so
// field names can be checked, then the parsed result.
import { VALHALLA_URL, valhallaRouter } from '../src/lib/routing';

const seattle = { lat: 47.6062, lng: -122.3321 };
// Lime Kiln Point, San Juan Island: only reachable by ferry from Seattle.
const limeKilnWater = { lat: 48.5157, lng: -123.1545 };
// Alki Point water, Seattle: reachable by road.
const alkiWater = { lat: 47.5763, lng: -122.4244 };

async function raw(path: string, body: unknown) {
  const res = await fetch(`${VALHALLA_URL}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  console.log(path, res.status, (await res.text()).slice(0, 1500));
}

await raw('/locate', {
  costing: 'auto',
  verbose: false,
  locations: [{ lat: limeKilnWater.lat, lon: limeKilnWater.lng, search_cutoff: 1500, search_filter: { exclude_ferry: true, exclude_tunnel: true } }],
});

const r = valhallaRouter();
const snapped = await r.snap([limeKilnWater, alkiWater, { lat: 47.9, lng: -122.62 } /* mid-Sound, nothing near */], 1500);
console.log('snapped', JSON.stringify(snapped));
const targets = snapped.filter((p): p is NonNullable<typeof p> => !!p);
await raw('/sources_to_targets', {
  costing: 'auto',
  units: 'kilometers',
  sources: [{ lat: seattle.lat, lon: seattle.lng }],
  targets: targets.map((t) => ({ lat: t.lat, lon: t.lng, search_cutoff: 300 })),
});
console.log('legs', JSON.stringify(await r.fromOrigin(seattle, targets)));

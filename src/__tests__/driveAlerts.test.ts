import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DRIVE_ALERTS,
  RENOTIFY_MS,
  currentGroups,
  pickViewpoints,
  runCheck,
  type DriveAlertSettings,
} from '../lib/driveAlerts';
import { distanceKm } from '../lib/geo';
import { parseMatrixRow, parseRouteSummary, parseSnap, type LatLng, type RouteLeg, type Router } from '../lib/routing';
import type { Sighting } from '../types';

const H = 3600e3;
const NOW = Date.UTC(2026, 10, 30, 20);
function s(id: string, minsAgo: number, lat: number, lng: number, extra: Partial<Sighting> = {}): Sighting {
  return { id, source: 'acartia', time: NOW - minsAgo * 60e3, lat, lng, species: 'orca', rawSpecies: 'Orca', pods: [], individuals: [], verified: true, ...extra };
}
const settings = (p: Partial<DriveAlertSettings> = {}): DriveAlertSettings => ({ ...DEFAULT_DRIVE_ALERTS, enabled: true, ...p });

const home: LatLng = { lat: 47.6062, lng: -122.3321 }; // Seattle

/**
 * Fake router: snaps every point to itself if it's east of a "shoreline" at
 * lng -122.43 (so points over open water don't snap), and drives at a
 * fixed speed, except to places west of -122.9, which only the full route finds.
 */
function fakeRouter(opts: { kmh?: number; farNeedsFullRoute?: boolean; ferryWestOf?: number } = {}) {
  const calls = { snap: 0, matrix: 0, route: 0 };
  const kmh = opts.kmh ?? 60;
  const leg = (o: LatLng, t: LatLng): RouteLeg => {
    const km = distanceKm(o.lat, o.lng, t.lat, t.lng) * 1.3;
    return { km, timeS: (km / kmh) * 3600 };
  };
  const router: Router = {
    async snap(points) {
      calls.snap++;
      return points.map((p) => (p.lng > -122.43 || p.lng < -122.9 ? p : null));
    },
    async fromOrigin(o, targets) {
      calls.matrix++;
      return targets.map((t) => (opts.farNeedsFullRoute && t.lng < -122.9 ? null : leg(o, t)));
    },
    async route(o, t) {
      calls.route++;
      return { ...leg(o, t), ferry: opts.ferryWestOf !== undefined && t.lng < opts.ferryWestOf };
    },
  };
  return { router, calls };
}

describe('drive-time alerts', () => {
  it('groups recent reports of the same animals and drops old or unwanted ones', () => {
    const groups = currentGroups(
      [
        s('a', 50, 47.6, -122.42, { pods: ['J'] }),
        s('b', 20, 47.62, -122.42, { pods: ['J'] }),
        s('old', 5 * 60, 47.7, -122.42),
        s('hump', 10, 47.65, -122.42, { species: 'humpback' }),
      ],
      settings({ species: ['orca'], maxAgeH: 2 }),
      NOW,
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].latest.id).toBe('b');
    expect(groups[0].label).toBe('Orcas (J pod)');
  });

  it('filters orcas by ecotype', () => {
    const list = [s('srkw', 10, 47.6, -122.42, { ecotype: 'southern-resident' }), s('t', 10, 47.9, -122.42, { ecotype: 'biggs' })];
    const g = currentGroups(list, settings({ orcaEcotype: 'biggs' }), NOW);
    expect(g.map((x) => x.latest.id)).toEqual(['t']);
  });

  it('keeps only road points close to the animals, spread out', () => {
    const whale = { lat: 47.6, lng: -122.4 };
    const pts = pickViewpoints(whale, [{ lat: 47.6, lng: -122.39 }, { lat: 47.6001, lng: -122.3901 }, null, { lat: 47.7, lng: -122.4 }]);
    expect(pts).toHaveLength(1); // the near-duplicate and the 11 km one are dropped
  });

  it('alerts by drive time, once per group per hour', async () => {
    const { router } = fakeRouter();
    const sightings = [s('j1', 15, 47.58, -122.41, { pods: ['J'] })];
    const first = await runCheck({ sightings, settings: settings({ maxMinutes: 30 }), origin: home, router, now: NOW });
    expect(first.notifications).toHaveLength(1);
    expect(first.notifications[0].title).toMatch(/^Orcas \(J pod\) \d+ min away$/);
    expect(first.results[0].withinLimit).toBe(true);

    // A new report of the same pod 20 minutes later: no second alert within the hour.
    const later = [...sightings, s('j2', -5, 47.57, -122.41, { pods: ['J'] })];
    const second = await runCheck({ sightings: later, settings: settings({ maxMinutes: 30 }), origin: home, state: first.state, router, now: NOW + 20 * 60e3 });
    expect(second.notifications).toHaveLength(0);

    const third = await runCheck({ sightings: later, settings: settings({ maxMinutes: 30 }), origin: home, state: second.state, router, now: NOW + RENOTIFY_MS + 60e3 });
    expect(third.notifications).toHaveLength(1);
  });

  it('alerts separately for different groups', async () => {
    const { router } = fakeRouter();
    const sightings = [s('j', 15, 47.58, -122.41, { pods: ['J'] }), s('t', 15, 47.65, -122.41, { individuals: ['T65A'], ecotype: 'biggs' })];
    const out = await runCheck({ sightings, settings: settings({ maxMinutes: 60 }), origin: home, router, now: NOW });
    expect(out.notifications.map((n) => n.key).sort()).toEqual(['orca:id:T65A', 'orca:pod:J']);
  });

  it('does not alert when the drive is longer than the limit, even if the crow-flies distance is short', async () => {
    const { router } = fakeRouter({ kmh: 10 }); // slow roads
    const out = await runCheck({ sightings: [s('j', 15, 47.58, -122.41)], settings: settings({ maxMinutes: 30 }), origin: home, router, now: NOW });
    expect(out.notifications).toHaveLength(0);
    expect(out.results[0].leg).not.toBeNull();
    expect(out.results[0].withinLimit).toBe(false);
  });

  it('uses driving distance when set to distance mode', async () => {
    const { router } = fakeRouter();
    const sightings = [s('j', 15, 47.58, -122.41)];
    const near = await runCheck({ sightings, settings: settings({ mode: 'distance', maxDistance: 10, units: 'km' }), origin: home, router, now: NOW });
    expect(near.notifications).toHaveLength(1);
    const far = await runCheck({ sightings, settings: settings({ mode: 'distance', maxDistance: 3, units: 'km' }), origin: home, router, now: NOW });
    expect(far.notifications).toHaveLength(0);
  });

  it('skips routing when even a straight line is beyond the limit', async () => {
    const { router, calls } = fakeRouter();
    const out = await runCheck({ sightings: [s('far', 15, 48.5, -122.41)], settings: settings({ maxMinutes: 20 }), origin: home, router, now: NOW });
    expect(out.results[0].tooFar).toBe(true);
    expect(calls).toEqual({ snap: 0, matrix: 0, route: 0 });
  });

  it('reports sightings with no road within view as unreachable', async () => {
    const { router } = fakeRouter();
    // Over "open water" between the shorelines of the fake router.
    const out = await runCheck({ sightings: [s('mid', 15, 47.6, -122.6)], settings: settings({ maxMinutes: 120 }), origin: home, router, now: NOW });
    expect(out.results[0].leg).toBeNull();
    expect(out.notifications).toHaveLength(0);
  });

  it('falls back to a full route when the matrix finds no path (long ferry trips)', async () => {
    const { router, calls } = fakeRouter({ farNeedsFullRoute: true });
    const island = s('sj', 15, 47.6, -122.95);
    const out = await runCheck({ sightings: [island], settings: settings({ maxMinutes: 180 }), origin: home, router, now: NOW });
    expect(calls.route).toBe(1);
    expect(out.results[0].leg).not.toBeNull();
    expect(out.notifications).toHaveLength(1);
    // Cached: no new requests on the next check.
    const again = await runCheck({ sightings: [island], settings: settings({ maxMinutes: 180 }), origin: home, state: out.state, router, now: NOW + 10 * 60e3 });
    expect(calls).toEqual({ snap: 1, matrix: 1, route: 1 });
    expect(again.notifications).toHaveLength(0);
  });

  it('expires old dedupe entries and caches', async () => {
    const { router } = fakeRouter();
    const out = await runCheck({ sightings: [s('j', 15, 47.58, -122.41)], settings: settings(), origin: home, router, now: NOW });
    const later = await runCheck({ sightings: [], settings: settings(), origin: home, state: out.state, router, now: NOW + 3 * 24 * H });
    expect(later.state).toEqual({ notified: {}, viewpoints: {}, routes: {} });
  });
});

describe('no ferries', () => {
  it('does not alert when the only way there within the limit is by ferry', async () => {
    const { router, calls } = fakeRouter({ ferryWestOf: -122.42 });
    const sightings = [s('island', 15, 47.6, -122.41, { pods: ['J'] })]; // all viewing spots need a ferry
    const withFerry = await runCheck({ sightings, settings: settings({ maxMinutes: 60 }), origin: home, router, now: NOW });
    expect(withFerry.notifications).toHaveLength(1);
    expect(calls.route).toBe(0); // no extra check needed when ferries are fine

    const out = await runCheck({ sightings, settings: settings({ maxMinutes: 60, noFerries: true }), origin: home, router, now: NOW });
    const viaRoad = out.results[0];
    // Spots east of -122.42 are reachable by road, so it still alerts, from one of those.
    expect(out.notifications).toHaveLength(1);
    expect(viaRoad.viewpoint!.lng).toBeGreaterThanOrEqual(-122.42);
    expect(viaRoad.leg!.ferry).toBe(false);
  });

  it('rules a sighting out when every spot needs a ferry', async () => {
    const { router } = fakeRouter({ ferryWestOf: 0 }); // everything "needs a ferry"
    const sightings = [s('island', 15, 47.58, -122.41)];
    const out = await runCheck({ sightings, settings: settings({ maxMinutes: 60, noFerries: true }), origin: home, router, now: NOW });
    expect(out.notifications).toHaveLength(0);
    expect(out.results[0].leg).toBeNull();
  });
});

describe('Valhalla responses', () => {
  it('parses /locate results', () => {
    expect(parseSnap({ edges: [{ correlated_lat: 48.51609, correlated_lon: -123.15122 }] })).toEqual({ lat: 48.51609, lng: -123.15122 });
    expect(parseSnap({ edges: null })).toBeNull();
    expect(parseSnap(undefined)).toBeNull();
  });

  it('parses a /sources_to_targets row with unreachable targets', () => {
    const res = {
      sources_to_targets: [
        [
          { from_index: 0, to_index: 0, time: null, distance: null },
          { from_index: 0, to_index: 1, time: 1122, distance: 11.648 },
        ],
      ],
    };
    expect(parseMatrixRow(res, 2)).toEqual([null, { timeS: 1122, km: 11.648 }]);
  });

  it('parses a /route summary', () => {
    expect(parseRouteSummary({ trip: { summary: { time: 11050.5, length: 182, has_ferry: true } } })).toEqual({ timeS: 11050.5, km: 182, ferry: true });
    expect(parseRouteSummary(null)).toBeNull();
  });
});

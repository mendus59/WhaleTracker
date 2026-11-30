// Drive-time alerts: notify when a recent sighting is within a set driving
// time or distance of the user, measured by road (with ferries) to the closest
// shore point you could watch from, not as the crow flies.
//
// Pure logic with the router, clock and storage passed in, so the same code
// runs in the web app, in the Android background runner and in tests.

import type { Ecotype, Sighting, SpeciesKey } from '../types';
import { destination, distanceKm } from './geo';
import type { LatLng, RouteLeg, Router } from './routing';
import { SPECIES } from './species';
import { buildTracks, groupKey, type Track } from './tracks';

export interface DriveAlertSettings {
  enabled: boolean;
  /** Compare against driving time or driving distance. */
  mode: 'time' | 'distance';
  maxMinutes: number;
  /** In `units`. */
  maxDistance: number;
  units: 'mi' | 'km';
  /** Which animals to alert for. */
  species: SpeciesKey[];
  /** Narrow orca alerts to one ecotype. */
  orcaEcotype: Ecotype | 'any';
  /** Only sightings reported within this many hours count as "still there". */
  maxAgeH: number;
  /** Measure from the device's location, or from a saved place. */
  origin: 'current' | 'saved';
  saved?: LatLng;
  /** Only count spots you can drive to without a ferry. */
  noFerries?: boolean;
}

export const DEFAULT_DRIVE_ALERTS: DriveAlertSettings = {
  enabled: false,
  mode: 'time',
  maxMinutes: 45,
  maxDistance: 30,
  units: 'mi',
  species: ['orca', 'humpback', 'gray', 'minke', 'fin'],
  orcaEcotype: 'any',
  maxAgeH: 2,
  origin: 'current',
  noFerries: false,
};

export const ALERT_SPECIES: SpeciesKey[] = ['orca', 'humpback', 'gray', 'minke', 'fin', 'dalls-porpoise', 'harbor-porpoise', 'dolphin', 'other'];

/** The same group is announced at most once per this period. */
export const RENOTIFY_MS = 3600e3;
/** A road point counts as a viewing spot if it's within this distance of the animals. */
export const VIEW_KM = 5;
/** Max road speed, for a straight-line lower bound that skips hopeless sightings. */
const MAX_ROAD_KMH = 115;
const KM_PER_MI = 1.609344;
const VIEWPOINT_TTL_MS = 48 * 3600e3;
const ROUTE_TTL_MS = 2 * 3600e3;

export interface DriveAlertState {
  /** alert key -> last notified (epoch ms) */
  notified: Record<string, number>;
  /** sighting id -> road points you could watch it from */
  viewpoints: Record<string, { at: number; points: LatLng[] }>;
  /** origin>target -> route */
  routes: Record<string, { at: number; leg: RouteLeg | null; full?: boolean }>;
}

export const emptyState = (): DriveAlertState => ({ notified: {}, viewpoints: {}, routes: {} });

export interface AlertResult {
  key: string;
  label: string;
  sighting: Sighting;
  /** Best route to a viewing spot; null if no road gets within VIEW_KM. */
  leg: RouteLeg | null;
  viewpoint?: LatLng;
  withinLimit: boolean;
  /** Skipped routing because even a straight line is beyond the limit. */
  tooFar?: boolean;
}

export interface AlertNotification {
  id: number;
  key: string;
  title: string;
  body: string;
}

export interface CheckOutcome {
  checkedAt: number;
  results: AlertResult[];
  notifications: AlertNotification[];
  state: DriveAlertState;
}

export function limitKm(s: DriveAlertSettings): number {
  return s.units === 'mi' ? s.maxDistance * KM_PER_MI : s.maxDistance;
}

function wanted(s: Sighting, settings: DriveAlertSettings): boolean {
  if (!settings.species.includes(s.species)) return false;
  if (s.species === 'orca' && settings.orcaEcotype !== 'any' && s.ecotype !== settings.orcaEcotype) return false;
  return true;
}

/**
 * Stable identity for "this sighting" across checks: the named pod or whales
 * if the reports say who it is, otherwise the first report of the track
 * (later reports of the same animals join the same track).
 */
export function alertKey(t: Track): string {
  const base = t.key.replace(/#\d+$/, '');
  if (!base.startsWith('sp:')) return `${t.points[0].species}:${base}`;
  return `first:${t.points[0].id}`;
}

/** Most recent report of each group of animals we'd alert for. */
export function currentGroups(sightings: Sighting[], settings: DriveAlertSettings, now: number): { key: string; label: string; latest: Sighting }[] {
  const from = now - Math.max(settings.maxAgeH, 0) * 3600e3;
  // Look back further than maxAge so tracks (and their keys) stay stable.
  const pool = sightings.filter((s) => s.time >= from - 12 * 3600e3 && s.time <= now + 5 * 60e3 && wanted(s, settings));
  return buildTracks(pool)
    .map((t) => ({ key: alertKey(t), label: describe(t), latest: t.points[t.points.length - 1] }))
    .filter((g) => g.latest.time >= from);
}

function describe(t: Track): string {
  const last = t.points[t.points.length - 1];
  const sp = SPECIES[last.species].label.replace(/ \(.*\)$/, '');
  const named = groupKey(last).startsWith('sp:') ? '' : last.individuals.length ? last.individuals.join(', ') : `${last.pods.join('/')} pod`;
  const plural = last.species === 'orca' ? 'Orcas' : last.count && last.count > 1 ? `${sp}s` : sp;
  return named ? `${plural} (${named})` : plural;
}

/** Candidate points around a sighting; each is later snapped to the nearest road. */
export function ringPoints(p: LatLng): LatLng[] {
  const out: LatLng[] = [p];
  for (const km of [1.5, 3.5]) {
    for (let b = 0; b < 360; b += 45) {
      const [lat, lng] = destination(p.lat, p.lng, b, km);
      out.push({ lat, lng });
    }
  }
  return out;
}

/** Road points within VIEW_KM of the animals, spread out so different shores are tried. */
export function pickViewpoints(whale: LatLng, snapped: (LatLng | null)[], max = 8): LatLng[] {
  const near = snapped
    .filter((p): p is LatLng => !!p)
    .map((p) => ({ p, d: distanceKm(whale.lat, whale.lng, p.lat, p.lng) }))
    .filter((x) => x.d <= VIEW_KM)
    .sort((a, b) => a.d - b.d);
  const kept: LatLng[] = [];
  for (const { p } of near) {
    if (kept.some((k) => distanceKm(k.lat, k.lng, p.lat, p.lng) < 1)) continue;
    kept.push(p);
    if (kept.length >= max) break;
  }
  return kept;
}

const r = (x: number, dp: number) => x.toFixed(dp);
const routeKeyFor = (noFerries: boolean) => (o: LatLng, t: LatLng) =>
  `${noFerries ? 'nf:' : ''}${r(o.lat, 3)},${r(o.lng, 3)}>${r(t.lat, 4)},${r(t.lng, 4)}`;

/** 32-bit notification id from a key, so a repeat replaces the earlier one. */
export function notificationId(key: string): number {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (Math.imul(31, h) + key.charCodeAt(i)) | 0;
  return Math.abs(h) || 1;
}

export function formatDuration(s: number): string {
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

export function formatDistance(km: number, units: 'mi' | 'km'): string {
  const v = units === 'mi' ? km / KM_PER_MI : km;
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units}`;
}

function ago(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60e3));
  return m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
}

export function notificationFor(res: AlertResult, settings: DriveAlertSettings, now: number): AlertNotification {
  const leg = res.leg!;
  const lead = settings.mode === 'time' ? formatDuration(leg.timeS) : formatDistance(leg.km, settings.units);
  const other = settings.mode === 'time' ? formatDistance(leg.km, settings.units) : formatDuration(leg.timeS);
  return {
    id: notificationId(res.key),
    key: res.key,
    title: `${res.label} ${lead} away`,
    body: `Reported ${ago(now - res.sighting.time)}. The nearest shore you can drive to is ${lead} (${other}) by road.`,
  };
}

function prune(state: DriveAlertState, now: number): DriveAlertState {
  const keep = <T extends { at: number }>(o: Record<string, T>, ttl: number) =>
    Object.fromEntries(Object.entries(o).filter(([, v]) => now - v.at < ttl));
  return {
    notified: Object.fromEntries(Object.entries(state.notified).filter(([, t]) => now - t < RENOTIFY_MS)),
    viewpoints: keep(state.viewpoints, VIEWPOINT_TTL_MS),
    routes: keep(state.routes, ROUTE_TTL_MS),
  };
}

/**
 * One check: find current groups, their viewing spots, the drive to each, and
 * which ones to announce. Returns the new state; the caller persists it and
 * shows the notifications.
 */
export async function runCheck(opts: {
  sightings: Sighting[];
  settings: DriveAlertSettings;
  origin: LatLng;
  state?: DriveAlertState;
  router: Router;
  now: number;
}): Promise<CheckOutcome> {
  const { sightings, settings, origin, router, now } = opts;
  const state = prune(opts.state ?? emptyState(), now);
  const limKm = limitKm(settings);
  const limS = settings.maxMinutes * 60;
  const noFerries = !!settings.noFerries;
  const routeOpts = { noFerries };
  const routeKey = routeKeyFor(noFerries);

  const groups = currentGroups(sightings, settings, now);
  const results: AlertResult[] = [];
  const toRoute: { g: (typeof groups)[number]; points: LatLng[] }[] = [];

  // 1. Cheap straight-line lower bound; then viewing spots (cached per sighting).
  const needSnap: (typeof groups)[number][] = [];
  for (const g of groups) {
    const s = g.latest;
    const crowKm = Math.max(0, distanceKm(origin.lat, origin.lng, s.lat, s.lng) - VIEW_KM);
    const tooFar = settings.mode === 'distance' ? crowKm > limKm : (crowKm / MAX_ROAD_KMH) * 3600 > limS;
    if (tooFar) {
      results.push({ key: g.key, label: g.label, sighting: s, leg: null, withinLimit: false, tooFar: true });
      continue;
    }
    if (!state.viewpoints[s.id]) needSnap.push(g);
  }
  // One small request per new sighting; only successful lookups are cached.
  let snapError: unknown;
  for (const g of needSnap) {
    const whale = { lat: g.latest.lat, lng: g.latest.lng };
    try {
      const snapped = await router.snap(ringPoints(whale), 1500);
      state.viewpoints[g.latest.id] = { at: now, points: pickViewpoints(whale, snapped) };
    } catch (e) {
      snapError = e;
    }
  }
  if (snapError && needSnap.every((g) => !state.viewpoints[g.latest.id])) throw snapError;
  for (const g of groups) {
    if (results.some((x) => x.key === g.key && x.tooFar)) continue;
    const points = state.viewpoints[g.latest.id]?.points ?? [];
    if (!points.length) results.push({ key: g.key, label: g.label, sighting: g.latest, leg: null, withinLimit: false });
    else toRoute.push({ g, points });
  }

  // 2. Drive from the origin to every viewing spot not already cached.
  const uncached: LatLng[] = [];
  for (const { points } of toRoute) for (const p of points) if (!state.routes[routeKey(origin, p)]) uncached.push(p);
  if (uncached.length) {
    const legs = await router.fromOrigin(origin, uncached, routeOpts);
    uncached.forEach((p, i) => (state.routes[routeKey(origin, p)] = { at: now, leg: legs[i] }));
  }

  // The matrix gives up on some long ferry trips (Seattle to San Juan Island
  // comes back empty while a full route finds it). If no spot of a group got
  // a route, try one full route to the spot nearest the animals.
  for (const { points } of toRoute) {
    const cached = points.map((p) => state.routes[routeKey(origin, p)]);
    if (cached.some((c) => c?.leg) || cached[0]?.full) continue;
    const leg = await router.route(origin, points[0], routeOpts);
    if (leg?.ferry && noFerries) {
      state.routes[routeKey(origin, points[0])] = { at: now, leg: null, full: true };
      continue;
    }
    state.routes[routeKey(origin, points[0])] = { at: now, leg, full: true };
  }

  // 3. Best spot per group, and whether it's within the limit.
  const notifications: AlertNotification[] = [];
  const within = (leg: RouteLeg) => (settings.mode === 'time' ? leg.timeS <= limS : leg.km <= limKm);
  for (const { g, points } of toRoute) {
    let best: { leg: RouteLeg; p: LatLng } | undefined;
    // With "no ferries", the matrix only avoids ferries where it can, so the
    // winning spot is confirmed with a full route; a ferry route rules it out.
    for (let attempt = 0; attempt <= points.length; attempt++) {
      best = undefined;
      for (const p of points) {
        const leg = state.routes[routeKey(origin, p)]?.leg;
        if (!leg) continue;
        const better = !best || (settings.mode === 'time' ? leg.timeS < best.leg.timeS : leg.km < best.leg.km);
        if (better) best = { leg, p };
      }
      if (!noFerries || !best || !within(best.leg) || best.leg.ferry === false) break;
      const k = routeKey(origin, best.p);
      const full = await router.route(origin, best.p, routeOpts);
      state.routes[k] = { at: now, leg: full && !full.ferry ? full : null, full: true };
    }
    const withinLimit = !!best && within(best.leg);
    const res: AlertResult = { key: g.key, label: g.label, sighting: g.latest, leg: best?.leg ?? null, viewpoint: best?.p, withinLimit };
    results.push(res);
    const last = state.notified[g.key];
    if (withinLimit && (last === undefined || now - last >= RENOTIFY_MS)) {
      notifications.push(notificationFor(res, settings, now));
      state.notified[g.key] = now;
    }
  }

  results.sort((a, b) => (a.leg?.timeS ?? Infinity) - (b.leg?.timeS ?? Infinity));
  return { checkedAt: now, results, notifications, state };
}

/** Compact, JSON-safe summary of a check for the settings screen. */
export interface CheckSummary {
  checkedAt: number;
  error?: string;
  origin?: LatLng & { source: string };
  items: { key: string; label: string; time: number; timeS?: number; km?: number; withinLimit: boolean; reason?: 'too-far' | 'no-shore' }[];
  notified: number;
}

export function summarize(o: CheckOutcome, origin: LatLng & { source: string }): CheckSummary {
  return {
    checkedAt: o.checkedAt,
    origin,
    notified: o.notifications.length,
    items: o.results.map((x) => ({
      key: x.key,
      label: x.label,
      time: x.sighting.time,
      timeS: x.leg?.timeS,
      km: x.leg?.km,
      withinLimit: x.withinLimit,
      reason: x.tooFar ? 'too-far' : x.leg ? undefined : 'no-shore',
    })),
  };
}

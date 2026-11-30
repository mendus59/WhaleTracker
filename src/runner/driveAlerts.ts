// Android background runner for drive-time alerts. Built on its own into
// dist/runners/drive-alerts.js (vite.runner.config.ts) and run by
// @capacitor/background-runner every ~15 minutes, and on demand by the app.
//
// The runner's JS context has fetch (method/headers/body only), CapacitorKV,
// CapacitorNotifications and CapacitorGeolocation; no DOM, URL or AbortController.
// Each event starts a fresh context, so all state lives in CapacitorKV.

import { fetchAcartia } from '../sources/acartia';
import { valhallaRouter } from '../lib/routing';
import {
  DEFAULT_DRIVE_ALERTS,
  emptyState,
  runCheck,
  summarize,
  type CheckSummary,
  type DriveAlertSettings,
  type DriveAlertState,
} from '../lib/driveAlerts';
import type { Sighting } from '../types';

const K = { settings: 'driveAlerts.settings', state: 'driveAlerts.state', status: 'driveAlerts.status', lastFix: 'driveAlerts.lastFix' };
/** A location the app saw is still good enough this long after. */
const LAST_FIX_MAX_AGE_MS = 3 * 3600e3;

function kvGet<T>(key: string, fallback: T): T {
  try {
    const v = CapacitorKV.get(key);
    const s = typeof v === 'string' ? v : v?.value;
    return s ? (JSON.parse(s) as T) : fallback;
  } catch {
    return fallback;
  }
}
const kvSet = (key: string, v: unknown) => CapacitorKV.set(key, JSON.stringify(v));

interface CheckArgs {
  settings?: DriveAlertSettings;
  /** Fresh fix from the app (navigator.geolocation), if it has one. */
  location?: { lat: number; lng: number; at: number };
  /** Sightings the app already loaded from all sources; else Acartia is fetched. */
  sightings?: Sighting[];
  /** Just save settings/location, don't check. */
  saveOnly?: boolean;
}

function pickOrigin(settings: DriveAlertSettings, args: CheckArgs, now: number) {
  if (settings.origin === 'saved') return settings.saved ? { ...settings.saved, source: 'saved place' } : null;
  if (args.location) return { lat: args.location.lat, lng: args.location.lng, source: 'this device (app open)' };
  try {
    const p = CapacitorGeolocation.getCurrentPosition();
    if (p && Number.isFinite(p.latitude) && Number.isFinite(p.longitude)) return { lat: p.latitude, lng: p.longitude, source: 'this device' };
  } catch {
    /* location off or not allowed in the background */
  }
  const fix = kvGet<{ lat: number; lng: number; at: number } | null>(K.lastFix, null);
  if (fix && now - fix.at < LAST_FIX_MAX_AGE_MS) return { lat: fix.lat, lng: fix.lng, source: 'last location seen by the app' };
  return null;
}

async function check(args: CheckArgs): Promise<CheckSummary | { saved: true }> {
  const now = Date.now();
  if (args.settings) kvSet(K.settings, args.settings);
  if (args.location) kvSet(K.lastFix, args.location);
  if (args.saveOnly) return { saved: true };

  const settings: DriveAlertSettings = { ...DEFAULT_DRIVE_ALERTS, ...kvGet<Partial<DriveAlertSettings>>(K.settings, {}) };
  if (!settings.enabled) return { checkedAt: now, items: [], notified: 0, error: 'Alerts are off.' };

  const origin = pickOrigin(settings, args, now);
  if (!origin) {
    const s: CheckSummary = { checkedAt: now, items: [], notified: 0, error: 'No location available. Allow location "all the time", or use a saved place.' };
    kvSet(K.status, s);
    return s;
  }

  try {
    const sightings = args.sightings ?? (await fetchAcartia());
    const outcome = await runCheck({
      sightings,
      settings,
      origin,
      state: kvGet<DriveAlertState>(K.state, emptyState()),
      router: valhallaRouter(),
      now,
    });
    kvSet(K.state, outcome.state);
    if (outcome.notifications.length) {
      CapacitorNotifications.schedule(
        outcome.notifications.map((n) => ({ id: n.id, title: n.title, body: n.body, autoCancel: true, group: 'drive-alerts' })),
      );
    }
    const s = summarize(outcome, origin);
    kvSet(K.status, s);
    return s;
  } catch (e) {
    const s: CheckSummary = { checkedAt: now, origin, items: [], notified: 0, error: e instanceof Error ? e.message : String(e) };
    kvSet(K.status, s);
    return s;
  }
}

addEventListener('checkDriveAlerts', (resolve: (v?: unknown) => void, reject: (e?: unknown) => void, args?: CheckArgs) => {
  check(args ?? {}).then(resolve, (e) => reject(e instanceof Error ? e.message : String(e)));
});

addEventListener('testDriveAlert', (resolve: (v?: unknown) => void) => {
  CapacitorNotifications.schedule([
    { id: 4242, title: 'WhaleTracker test alert', body: 'Drive-time alerts can reach you. You will get one like this when whales are within reach.', autoCancel: true },
  ]);
  resolve({ ok: true });
});

addEventListener('getDriveAlertStatus', (resolve: (v?: unknown) => void) => {
  resolve({ status: kvGet<CheckSummary | null>(K.status, null) });
});

// The runner calls listeners as (resolve, reject, args); declare that shape.
declare function addEventListener(event: string, handler: (resolve: (v?: unknown) => void, reject: (e?: unknown) => void, args?: any) => void): void;

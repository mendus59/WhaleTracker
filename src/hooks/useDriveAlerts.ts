import { useCallback, useEffect, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import {
  DEFAULT_DRIVE_ALERTS,
  emptyState,
  runCheck,
  summarize,
  type CheckSummary,
  type DriveAlertSettings,
  type DriveAlertState,
} from '../lib/driveAlerts';
import { valhallaRouter, type LatLng } from '../lib/routing';
import type { Sighting } from '../types';

// Must match plugins.BackgroundRunner.label in capacitor.config.ts.
export const RUNNER_LABEL = 'com.mendus59.whaletracker.drivealerts';
const SETTINGS_KEY = 'whaletracker.driveAlerts.settings';
const STATE_KEY = 'whaletracker.driveAlerts.state';
const STATUS_KEY = 'whaletracker.driveAlerts.status';
/** While the app is open; the Android background runner covers the rest. */
const CHECK_EVERY_MS = 10 * 60e3;

const native = Capacitor.isNativePlatform();

function load<T>(key: string, fallback: T): T {
  try {
    const s = localStorage.getItem(key);
    return s ? { ...fallback, ...JSON.parse(s) } : fallback;
  } catch {
    return fallback;
  }
}
function save(key: string, v: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* private mode */
  }
}

const runner = () => import('@capacitor/background-runner').then((m) => m.BackgroundRunner);

function currentPosition(): Promise<LatLng & { at: number }> {
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) return reject(new Error('Location is not available on this device.'));
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, at: Date.now() }),
      (e) => reject(new Error(e.code === e.PERMISSION_DENIED ? 'Location permission was denied.' : e.message || 'Could not get your location.')),
      { enableHighAccuracy: false, maximumAge: 5 * 60e3, timeout: 20e3 },
    );
  });
}

/**
 * Drive-time alert settings (kept on this device) and the checks that use them.
 * Android: checks run in the background runner (also while the app is closed)
 * and post system notifications. Web: checks run while the page is open and
 * use browser notifications.
 */
export function useDriveAlerts(sightings: Sighting[]) {
  const [settings, setSettings] = useState<DriveAlertSettings>(() => load(SETTINGS_KEY, DEFAULT_DRIVE_ALERTS));
  const [status, setStatus] = useState<CheckSummary | null>(() => load<CheckSummary | null>(STATUS_KEY, null));
  const [checking, setChecking] = useState(false);
  const [permissionError, setPermissionError] = useState<string>();
  const sightingsRef = useRef(sightings);
  sightingsRef.current = sightings;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const busy = useRef(false);

  const report = (s: CheckSummary) => {
    setStatus(s);
    save(STATUS_KEY, s);
  };

  const check = useCallback(async () => {
    const st = settingsRef.current;
    if (!st.enabled || busy.current) return;
    busy.current = true;
    setChecking(true);
    try {
      let location: (LatLng & { at: number }) | undefined;
      if (st.origin === 'current') {
        try {
          location = await currentPosition();
        } catch (e) {
          if (!native) throw e; // the runner can still try its own location
        }
      }
      // Only what a check can use, so the hand-off to the runner stays small.
      const cutoff = Date.now() - (st.maxAgeH + 12) * 3600e3;
      const recent = sightingsRef.current.filter((s) => s.time >= cutoff && st.species.includes(s.species));
      if (native) {
        const r = await runner();
        const res = (await r.dispatchEvent({
          label: RUNNER_LABEL,
          event: 'checkDriveAlerts',
          details: { settings: st, location, sightings: recent.length ? recent : undefined },
        })) as CheckSummary;
        if (res && 'checkedAt' in res) report(res);
      } else {
        const origin = st.origin === 'saved' ? st.saved : location;
        if (!origin) throw new Error('Set a saved place first.');
        const outcome = await runCheck({
          sightings: recent,
          settings: st,
          origin,
          state: load<DriveAlertState>(STATE_KEY, emptyState()),
          router: valhallaRouter(),
          now: Date.now(),
        });
        save(STATE_KEY, outcome.state);
        if ('Notification' in window && Notification.permission === 'granted') {
          for (const n of outcome.notifications) {
            try {
              new Notification(n.title, { body: n.body, tag: n.key });
            } catch {
              /* e.g. Chrome on Android needs a service worker for this */
            }
          }
        }
        report(summarize(outcome, { ...origin, source: st.origin === 'saved' ? 'saved place' : 'this device' }));
      }
    } catch (e) {
      report({ checkedAt: Date.now(), items: [], notified: 0, error: e instanceof Error ? e.message : String(e) });
    } finally {
      busy.current = false;
      setChecking(false);
    }
  }, []);

  const update = useCallback(
    async (patch: Partial<DriveAlertSettings>) => {
      const turningOn = !!patch.enabled && !settingsRef.current.enabled;
      const next = { ...settingsRef.current, ...patch };
      setPermissionError(undefined);
      // Apply the change first. Waiting for the permission prompt here left the
      // switch stuck off on Android whenever the request failed or never answered.
      settingsRef.current = next;
      setSettings(next);
      save(SETTINGS_KEY, next);
      if (native) {
        // Background checks read settings from the runner's own storage.
        runner()
          .then((r) => r.dispatchEvent({ label: RUNNER_LABEL, event: 'checkDriveAlerts', details: { settings: next, saveOnly: true } }))
          .catch(() => {});
      }
      if (turningOn) {
        try {
          const err = await requestPermissions(next);
          if (err) setPermissionError(err);
        } catch (e) {
          setPermissionError(`Couldn't ask for permissions: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    },
    [],
  );

  // Check now when switched on or changed, then every 10 minutes while open.
  const settingsJson = JSON.stringify(settings);
  useEffect(() => {
    if (!settings.enabled) return;
    const first = setTimeout(check, 1500);
    const t = setInterval(check, CHECK_EVERY_MS);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settingsJson, check]);

  // Once sightings first arrive, check with them.
  const hasSightings = sightings.length > 0;
  useEffect(() => {
    if (hasSightings && settingsRef.current.enabled) check();
  }, [hasSightings, check]);

  const saveCurrentPlace = useCallback(async () => {
    try {
      const p = await currentPosition();
      await update({ origin: 'saved', saved: { lat: p.lat, lng: p.lng } });
    } catch (e) {
      setPermissionError(e instanceof Error ? e.message : String(e));
    }
  }, [update]);

  const testNotification = useCallback(async () => {
    setPermissionError(undefined);
    if (native) {
      try {
        const r = await runner();
        await r.requestPermissions({ apis: ['notifications'] });
        await r.dispatchEvent({ label: RUNNER_LABEL, event: 'testDriveAlert', details: {} });
      } catch (e) {
        setPermissionError(`Couldn't send a test alert: ${e instanceof Error ? e.message : String(e)}`);
      }
    } else if ('Notification' in window) {
      if ((await Notification.requestPermission()) !== 'granted') return setPermissionError('Notifications are blocked for this site.');
      try {
        new Notification('WhaleTracker test alert', { body: 'Drive-time alerts can reach you here while this page is open.' });
      } catch {
        setPermissionError('This browser only shows notifications from installed apps. Use the Android app.');
      }
    } else {
      setPermissionError('This browser does not support notifications.');
    }
  }, []);

  return { settings, update, status, checking, check, permissionError, saveCurrentPlace, testNotification, native };
}

async function requestPermissions(s: DriveAlertSettings): Promise<string | undefined> {
  if (native) {
    const r = await runner();
    const apis: ('notifications' | 'geolocation')[] = s.origin === 'current' ? ['notifications', 'geolocation'] : ['notifications'];
    const res = await r.requestPermissions({ apis });
    if (res.notifications === 'denied') return 'Notifications are turned off for WhaleTracker in Android settings.';
    if (s.origin === 'current' && res.geolocation === 'denied') return 'Location is turned off for WhaleTracker. Allow it, or use a saved place.';
    return undefined;
  }
  if (!('Notification' in window)) return 'This browser does not support notifications.';
  const p = await Notification.requestPermission();
  return p === 'granted' ? undefined : 'Notifications are blocked for this site.';
}

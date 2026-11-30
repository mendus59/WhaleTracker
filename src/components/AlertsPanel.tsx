import type { Ecotype, SpeciesKey } from '../types';
import { ALERT_SPECIES, formatDistance, formatDuration, type CheckSummary, type DriveAlertSettings } from '../lib/driveAlerts';
import { ECOTYPE_LABEL, SPECIES } from '../lib/species';

interface Props {
  settings: DriveAlertSettings;
  onChange: (patch: Partial<DriveAlertSettings>) => void;
  status: CheckSummary | null;
  checking: boolean;
  onCheck: () => void;
  onSaveCurrentPlace: () => void;
  onTest: () => void;
  permissionError?: string;
  native: boolean;
}

const MINUTES = [15, 20, 30, 45, 60, 75, 90, 120, 150, 180];
const DISTANCES = [5, 10, 15, 20, 30, 40, 50, 75, 100];
const AGES = [1, 2, 3, 4, 6];

function toggle<T>(list: T[], v: T): T[] {
  return list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
}

const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

export function AlertsPanel({ settings: s, onChange, status, checking, onCheck, onSaveCurrentPlace, onTest, permissionError, native }: Props) {
  return (
    <section className="filters alerts" aria-label="Drive-time alerts">
      <label className="check toggle">
        <input type="checkbox" checked={s.enabled} onChange={(e) => onChange({ enabled: e.target.checked })} />
        <strong>Alert me when whales are within driving reach</strong>
      </label>
      <p className="muted small">
        Measured by road{s.noFerries ? ', without ferries,' : ', with ferries,'} to the nearest shore within {5} km of the animals, not in a straight line.
        {native
          ? ' Checks run about every 15 minutes, also while the app is closed.'
          : ' On the web, checks only run while this page is open. Use the Android app for alerts in the background.'}
      </p>
      {permissionError && <p className="error small">{permissionError}</p>}

      <fieldset disabled={!s.enabled}>
        <div className="row">
          <div className="field" role="group" aria-label="Alert within">
            <span>Alert within</span>
            <div className="seg">
              <button type="button" className={s.mode === 'time' ? 'on' : ''} onClick={() => onChange({ mode: 'time' })}>
                Drive time
              </button>
              <button type="button" className={s.mode === 'distance' ? 'on' : ''} onClick={() => onChange({ mode: 'distance' })}>
                Distance
              </button>
            </div>
          </div>
          {s.mode === 'time' ? (
            <label>
              <span>Up to</span>
              <select value={s.maxMinutes} onChange={(e) => onChange({ maxMinutes: Number(e.target.value) })}>
                {[...new Set([...MINUTES, s.maxMinutes])].sort((a, b) => a - b).map((m) => (
                  <option key={m} value={m}>
                    {formatDuration(m * 60)}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <label>
              <span>Up to</span>
              <span className="pair">
                <select value={s.maxDistance} onChange={(e) => onChange({ maxDistance: Number(e.target.value) })}>
                  {[...new Set([...DISTANCES, s.maxDistance])].sort((a, b) => a - b).map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
                <select value={s.units} onChange={(e) => onChange({ units: e.target.value as 'mi' | 'km' })} aria-label="Units">
                  <option value="mi">mi</option>
                  <option value="km">km</option>
                </select>
              </span>
            </label>
          )}
        </div>

        <label className="check">
          <input type="checkbox" checked={!!s.noFerries} onChange={(e) => onChange({ noFerries: e.target.checked })} />
          No ferries: only alert if I can get there without one
        </label>

        <label>
          <span>From</span>
          <select value={s.origin} onChange={(e) => onChange({ origin: e.target.value as DriveAlertSettings['origin'] })}>
            <option value="current">Where I am</option>
            <option value="saved" disabled={!s.saved}>
              My saved place{s.saved ? ` (${s.saved.lat.toFixed(3)}, ${s.saved.lng.toFixed(3)})` : ' (not set)'}
            </option>
          </select>
        </label>
        <button type="button" className="link small" onClick={onSaveCurrentPlace}>
          {s.saved ? 'Replace saved place with where I am now' : 'Save where I am now as my place (e.g. home)'}
        </button>
        {native && s.origin === 'current' && (
          <p className="muted small">
            For alerts on the move while the app is closed, set WhaleTracker's location permission to “Allow all the time” in Android settings.
          </p>
        )}

        <fieldset>
          <legend>Animals</legend>
          <div className="chips">
            {ALERT_SPECIES.map((k: SpeciesKey) => (
              <button
                type="button"
                key={k}
                className={`chip ${s.species.includes(k) ? 'on' : ''}`}
                onClick={() => onChange({ species: toggle(s.species, k) })}
                aria-pressed={s.species.includes(k)}
              >
                <i style={{ background: SPECIES[k].color }} />
                {SPECIES[k].label}
              </button>
            ))}
          </div>
        </fieldset>

        {s.species.includes('orca') && (
          <label>
            <span>Orcas</span>
            <select value={s.orcaEcotype} onChange={(e) => onChange({ orcaEcotype: e.target.value as Ecotype | 'any' })}>
              <option value="any">Any orcas</option>
              <option value="southern-resident">Only {ECOTYPE_LABEL['southern-resident']}</option>
              <option value="biggs">Only {ECOTYPE_LABEL.biggs}</option>
            </select>
          </label>
        )}

        <label>
          <span>Count sightings reported in the last</span>
          <select value={s.maxAgeH} onChange={(e) => onChange({ maxAgeH: Number(e.target.value) })}>
            {AGES.map((h) => (
              <option key={h} value={h}>
                {h} hour{h > 1 ? 's' : ''}
              </option>
            ))}
          </select>
        </label>
        <p className="muted small">You get at most one alert per hour for the same whale or pod.</p>

        <div className="row">
          <button type="button" className="btn" onClick={onCheck} disabled={checking}>
            {checking ? 'Checking…' : 'Check now'}
          </button>
          <button type="button" className="btn-ghost" onClick={onTest}>
            Send a test alert
          </button>
        </div>
      </fieldset>

      {s.enabled && status && <Status status={status} settings={s} />}
    </section>
  );
}

function Status({ status, settings }: { status: CheckSummary; settings: DriveAlertSettings }) {
  return (
    <div className="alert-status">
      <h3>Last check {clock(status.checkedAt)}</h3>
      {status.error && <p className="error small">{status.error}</p>}
      {status.origin && <p className="muted small">From {status.origin.source}.</p>}
      {!status.error && !status.items.length && <p className="muted small">No matching sightings right now.</p>}
      <ul>
        {status.items.slice(0, 12).map((it) => (
          <li key={it.key} className={it.withinLimit ? 'in' : ''}>
            <span>{it.label}</span>
            <small className="muted">
              {it.timeS !== undefined && it.km !== undefined
                ? `${formatDuration(it.timeS)} · ${formatDistance(it.km, settings.units)}`
                : it.reason === 'too-far'
                  ? 'too far'
                  : 'no shore you can drive to'}
              {' · seen '}
              {clock(it.time)}
            </small>
          </li>
        ))}
      </ul>
    </div>
  );
}

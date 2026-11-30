// Road routing that knows about ferries, via Valhalla (OpenStreetMap data).
// The public FOSSGIS server needs no key and is what openstreetmap.org's own
// directions use; it's fair-use, so callers cache results and batch requests.
// Only fetch with method/headers/body is used, so this also runs inside the
// Android background runner (no URL, AbortController or Request there).

export const VALHALLA_URL = 'https://valhalla1.openstreetmap.de';

export interface LatLng {
  lat: number;
  lng: number;
}

export interface RouteLeg {
  /** Seconds, including ferry crossings (not waiting time at the terminal). */
  timeS: number;
  km: number;
  /** Known only from a full route: whether it takes a ferry. */
  ferry?: boolean;
}

export interface RouteOptions {
  /** Steer clear of ferries. Valhalla treats this as "avoid", not "never", so check `ferry` on a full route. */
  noFerries?: boolean;
}

export interface Router {
  /**
   * Snap each point to the nearest drivable road (not a ferry) within
   * `cutoffM` metres. null where there is none.
   */
  snap(points: LatLng[], cutoffM: number): Promise<(LatLng | null)[]>;
  /** Driving time and distance from one origin to each target; null if unreachable. */
  fromOrigin(origin: LatLng, targets: LatLng[], opts?: RouteOptions): Promise<(RouteLeg | null)[]>;
  /**
   * One full route. Slower, but finds long multi-ferry trips (e.g. Seattle to
   * San Juan Island) that the matrix search gives up on. null if no route.
   */
  route(origin: LatLng, target: LatLng, opts?: RouteOptions): Promise<RouteLeg | null>;
}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<any>;
  text(): Promise<string>;
}>;

/** Matrix requests are split so each stays well under the server's location limit. */
const MATRIX_CHUNK = 40;

export function valhallaRouter(baseUrl = VALHALLA_URL, fetchImpl: FetchLike = (u, i) => fetch(u, i)): Router {
  async function post(path: string, body: unknown, nullOnNoRoute = false): Promise<any> {
    const res = await fetchImpl(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    // Valhalla answers 400 with error_code 442 ("No path could be found").
    if (nullOnNoRoute && res.status === 400) {
      try {
        const j = await res.json();
        if (j?.error_code === 442 || /no path/i.test(String(j?.error ?? ''))) return null;
        throw new Error(`Routing HTTP 400: ${String(j?.error ?? '').slice(0, 200)}`);
      } catch (e) {
        if (e instanceof Error && e.message.startsWith('Routing')) throw e;
        throw new Error('Routing HTTP 400');
      }
    }
    if (!res.ok) {
      let detail = '';
      try {
        detail = (await res.text()).slice(0, 200);
      } catch {
        /* ignore */
      }
      throw new Error(`Routing HTTP ${res.status}${detail ? `: ${detail}` : ''}`);
    }
    return res.json();
  }

  return {
    async snap(points, cutoffM) {
      if (!points.length) return [];
      const body = {
        costing: 'auto',
        verbose: false,
        locations: points.map((p) => ({
          lat: p.lat,
          lon: p.lng,
          search_cutoff: cutoffM,
          // Don't "view" whales from a ferry lane or a tunnel.
          search_filter: { exclude_ferry: true, exclude_tunnel: true },
        })),
      };
      const rows: any[] = await post('/locate', body);
      return points.map((_, i) => parseSnap(rows?.[i]));
    },

    async fromOrigin(origin, targets, opts) {
      const out: (RouteLeg | null)[] = [];
      for (let i = 0; i < targets.length; i += MATRIX_CHUNK) {
        const chunk = targets.slice(i, i + MATRIX_CHUNK);
        const body = {
          costing: 'auto',
          ...costingOptions(opts),
          units: 'kilometers',
          sources: [{ lat: origin.lat, lon: origin.lng }],
          // The targets are already on a road, so snap them tightly.
          targets: chunk.map((t) => ({ lat: t.lat, lon: t.lng, search_cutoff: 300 })),
        };
        const res = await post('/sources_to_targets', body);
        out.push(...parseMatrixRow(res, chunk.length));
      }
      return out;
    },

    async route(origin, target, opts) {
      const res = await post(
        '/route',
        {
          costing: 'auto',
          ...costingOptions(opts),
          units: 'kilometers',
          directions_type: 'none',
          locations: [
            { lat: origin.lat, lon: origin.lng },
            { lat: target.lat, lon: target.lng, search_cutoff: 300 },
          ],
        },
        true,
      );
      return parseRouteSummary(res);
    },
  };
}

const costingOptions = (opts?: RouteOptions) => (opts?.noFerries ? { costing_options: { auto: { use_ferry: 0 } } } : {});

export function parseRouteSummary(res: any): RouteLeg | null {
  const sum = res?.trip?.summary;
  const t = sum?.time;
  const d = sum?.length;
  if (typeof t !== 'number' || typeof d !== 'number') return null;
  return { timeS: t, km: d, ferry: sum?.has_ferry === true };
}

/** One /locate result: the closest edge's correlated point. */
export function parseSnap(row: any): LatLng | null {
  const edges: any[] = Array.isArray(row?.edges) ? row.edges : [];
  for (const e of edges) {
    const lat = Number(e?.correlated_lat);
    const lng = Number(e?.correlated_lon);
    if (Number.isFinite(lat) && Number.isFinite(lng)) return { lat, lng };
  }
  return null;
}

/** First (only) source row of a /sources_to_targets response. */
export function parseMatrixRow(res: any, n: number): (RouteLeg | null)[] {
  const row: any[] = res?.sources_to_targets?.[0] ?? [];
  const out: (RouteLeg | null)[] = new Array(n).fill(null);
  row.forEach((cell, j) => {
    const idx = Number.isInteger(cell?.to_index) ? cell.to_index : j;
    const t = cell?.time;
    const d = cell?.distance;
    if (idx < n && typeof t === 'number' && typeof d === 'number' && Number.isFinite(t) && Number.isFinite(d)) {
      out[idx] = { timeS: t, km: d };
    }
  });
  return out;
}

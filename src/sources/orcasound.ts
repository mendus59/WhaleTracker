import { inRegion } from '../config/region';
import { normalizeSpecies } from '../lib/species';
import { parseIndividuals } from '../lib/individuals';
import type { Sighting, SpeciesKey } from '../types';

// Orcasound hydrophone network: listeners on live.orcasound.net press "I hear
// something" and tag it whale / vessel / other. The JSON:API at /api/json is
// open with no key. We keep human-reported whale detections only (machine
// detections from the AI model are unreviewed), and fold reports from one
// hydrophone that are close in time into one sighting at the hydrophone.
// https://github.com/orcasound/orcasite
const BASE = 'https://live.orcasound.net/api/json/detections';
const LIMIT = 100;
const MAX_PAGES = 10;
/** Reports from one hydrophone less than this far apart are the same encounter. */
export const BOUT_GAP_MS = 30 * 60e3;

interface JsonApiRef {
  id: string;
  type: string;
}

export interface OrcasoundDetection {
  id: string;
  attributes: {
    timestamp?: string;
    category?: string | null;
    description?: string | null;
    source?: string | null;
  };
  relationships?: { feed?: { data?: JsonApiRef | null } };
}

export interface OrcasoundFeed {
  id: string;
  attributes: {
    name?: string;
    slug?: string;
    lat_lng?: { lat: number; lng: number } | null;
    location_point?: { coordinates?: [number, number] } | null;
  };
}

function feedPosition(f: OrcasoundFeed): [number, number] | null {
  const ll = f.attributes.lat_lng;
  if (ll && Number.isFinite(ll.lat) && Number.isFinite(ll.lng)) return [ll.lat, ll.lng];
  const c = f.attributes.location_point?.coordinates;
  if (c && Number.isFinite(c[0]) && Number.isFinite(c[1])) return [c[1], c[0]];
  return null;
}

/** Listener shorthand: "hb" humpback, S1/S10 call types are Southern Resident calls. */
function speciesFrom(text: string): SpeciesKey {
  if (/\bhb\b|\bhumpies?\b/i.test(text)) return 'humpback';
  const s = normalizeSpecies(text);
  if (s !== 'other') return s;
  if (/\bS\d{1,2}[a-z]?\b|\bcalls?\b|\bclicks?\b|\bwhistles?\b|\becholocation\b/i.test(text)) return 'orca';
  return 'other';
}

/** Group detections into one sighting per hydrophone encounter. */
export function boutsToSightings(detections: OrcasoundDetection[], feeds: Map<string, OrcasoundFeed>): Sighting[] {
  const byFeed = new Map<string, { d: OrcasoundDetection; time: number }[]>();
  for (const d of detections) {
    if (d.attributes.category !== 'whale') continue;
    const feedId = d.relationships?.feed?.data?.id;
    const time = Date.parse(d.attributes.timestamp ?? '');
    if (!feedId || !Number.isFinite(time)) continue;
    if (!byFeed.has(feedId)) byFeed.set(feedId, []);
    byFeed.get(feedId)!.push({ d, time });
  }
  const out: Sighting[] = [];
  for (const [feedId, rows] of byFeed) {
    const feed = feeds.get(feedId);
    const pos = feed && feedPosition(feed);
    if (!feed || !pos || !inRegion(pos[0], pos[1])) continue;
    rows.sort((a, b) => a.time - b.time);
    let bout: typeof rows = [];
    const flush = () => {
      if (!bout.length) return;
      const notes = [...new Set(bout.map((r) => r.d.attributes.description?.trim()).filter((x): x is string => !!x))];
      const text = notes.join(' · ');
      const ids = parseIndividuals(text);
      const species = ids.pods.length || ids.ecotype ? 'orca' : speciesFrom(text);
      const name = feed.attributes.name ?? 'hydrophone';
      const n = bout.length;
      out.push({
        id: `orcasound:${bout[0].d.id}`,
        source: 'orcasound',
        time: bout[0].time,
        lat: pos[0],
        lng: pos[1],
        species,
        rawSpecies: `Heard on the ${name} hydrophone`,
        ecotype: ids.ecotype,
        pods: ids.pods,
        individuals: ids.individuals,
        comments: `${n} listener report${n > 1 ? 's' : ''} of whale sounds at ${name}${text ? `: ${text}` : '.'}`,
        url: feed.attributes.slug ? `https://live.orcasound.net/listen/${feed.attributes.slug}` : 'https://live.orcasound.net',
        observer: 'Orcasound listeners',
        verified: false,
      });
      bout = [];
    };
    for (const r of rows) {
      if (bout.length && r.time - bout[bout.length - 1].time > BOUT_GAP_MS) flush();
      bout.push(r);
    }
    flush();
  }
  return out;
}

export function orcasoundUrl(since: number, offset: number): string {
  const p = new URLSearchParams({
    'filter[category]': 'whale',
    'filter[source]': 'human',
    'filter[timestamp][greater_than]': new Date(since).toISOString(),
    'fields[detection]': 'timestamp,category,description,source',
    include: 'feed',
    sort: '-timestamp',
    'page[limit]': String(LIMIT),
    'page[offset]': String(offset),
  });
  return `${BASE}?${p}`;
}

export async function fetchOrcasound(since: number, signal?: AbortSignal, opts: { maxPages?: number } = {}): Promise<Sighting[]> {
  const maxPages = opts.maxPages ?? MAX_PAGES;
  const detections: OrcasoundDetection[] = [];
  const feeds = new Map<string, OrcasoundFeed>();
  for (let page = 0; page < maxPages; page++) {
    const res = await fetch(orcasoundUrl(since, page * LIMIT), { signal, headers: { Accept: 'application/vnd.api+json' } });
    if (!res.ok) throw new Error(`Orcasound HTTP ${res.status}`);
    const body = await res.json();
    const rows: OrcasoundDetection[] = body.data ?? [];
    detections.push(...rows);
    for (const inc of (body.included ?? []) as OrcasoundFeed[]) if ((inc as unknown as JsonApiRef).type === 'feed') feeds.set(inc.id, inc);
    if (rows.length < LIMIT || !body.links?.next) break;
  }
  // A bout that starts right at the window edge may be the tail of an earlier
  // one; drop it so overlapping ingest runs don't save it under a second id.
  return boutsToSightings(detections, feeds).filter((s) => s.time >= since + BOUT_GAP_MS);
}

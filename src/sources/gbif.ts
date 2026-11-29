import { REGION_WKT, inRegion } from '../config/region';
import { normalizeSpecies } from '../lib/species';
import { parseIndividuals } from '../lib/individuals';
import type { Sighting } from '../types';

// GBIF (Global Biodiversity Information Facility) occurrence search. Open API,
// no key. Around Puget Sound it is mostly Happywhale photo-ID encounters
// (killer, humpback, gray and minke whales, often naming the individual), plus
// museum and survey datasets. https://techdocs.gbif.org/en/openapi/
const BASE = 'https://api.gbif.org/v1/occurrence/search';
const CETACEA_TAXON_KEY = 733; // order Cetacea in the GBIF backbone
const LIMIT = 300; // GBIF's maximum page size
const MAX_PAGES = 10;
/** iNaturalist research-grade observations; we already read iNaturalist directly. */
export const INATURALIST_DATASET_KEY = '50c9509d-22c7-4a22-a47d-8c48425ef4a7';

export interface GbifRecord {
  key?: number;
  gbifID?: string;
  datasetKey?: string;
  datasetName?: string;
  decimalLatitude?: number;
  decimalLongitude?: number;
  eventDate?: string;
  scientificName?: string;
  vernacularName?: string;
  individualCount?: number;
  occurrenceRemarks?: string;
  catalogNumber?: string;
  organismID?: string;
  references?: string;
  recordedBy?: string;
  institutionCode?: string;
  basisOfRecord?: string;
  occurrenceStatus?: string;
  media?: { type?: string; identifier?: string }[];
}

/** Happywhale packs a JSON blob into occurrenceRemarks; pull out the readable parts. */
export function parseGbifRemarks(raw: string | undefined): { text?: string; organismName?: string } {
  if (!raw) return {};
  const i = raw.indexOf('{');
  if (i >= 0) {
    try {
      const j = JSON.parse(raw.slice(i)) as { organism_name?: string; occurrence_remarks?: string };
      const remarks = j.occurrence_remarks && j.occurrence_remarks !== '(no remarks)' ? j.occurrence_remarks : undefined;
      const lead = raw.slice(0, i).replace(/[;\s]+$/, '').trim();
      const text = [j.organism_name && `Known as ${j.organism_name}`, remarks, lead].filter(Boolean).join('. ');
      return { text: text || undefined, organismName: j.organism_name };
    } catch {
      // not JSON after all; fall through
    }
  }
  return { text: raw.trim() || undefined };
}

export function normalizeGbif(r: GbifRecord): Sighting | null {
  if (r.datasetKey === INATURALIST_DATASET_KEY || r.occurrenceStatus === 'ABSENT') return null;
  const lat = r.decimalLatitude;
  const lng = r.decimalLongitude;
  const time = r.eventDate ? Date.parse(r.eventDate.split('/')[0]) : NaN;
  if (lat == null || lng == null || !Number.isFinite(time) || !inRegion(lat, lng)) return null;
  const id = r.gbifID ?? (r.key != null ? String(r.key) : undefined);
  if (!id) return null;
  const { text, organismName } = parseGbifRemarks(r.occurrenceRemarks);
  const ids = parseIndividuals(text);
  const count = Number(r.individualCount);
  const link = [r.catalogNumber, r.references, r.organismID].find((u) => u?.startsWith('http'));
  return {
    id: `gbif:${id}`,
    source: 'gbif',
    time,
    lat,
    lng,
    species: normalizeSpecies(r.scientificName, r.vernacularName, organismName),
    rawSpecies: r.vernacularName ? `${r.vernacularName} (${r.scientificName})` : r.scientificName ?? 'Cetacea',
    ecotype: ids.ecotype,
    pods: ids.pods,
    individuals: ids.individuals,
    count: Number.isFinite(count) && count > 0 ? count : undefined,
    comments: text,
    url: link ?? `https://www.gbif.org/occurrence/${id}`,
    photoUrl: r.media?.find((m) => m.type === 'StillImage' && m.identifier?.startsWith('http'))?.identifier,
    observer: r.datasetName || r.institutionCode || r.recordedBy,
    // Curated photo-ID catalogues and specimens; GBIF has no per-record review flag.
    verified: true,
  };
}

export function gbifUrl(since: number, offset: number): string {
  const p = new URLSearchParams({
    taxonKey: String(CETACEA_TAXON_KEY),
    geometry: REGION_WKT,
    eventDate: `${new Date(since).toISOString().slice(0, 10)},${new Date(Date.now() + 864e5).toISOString().slice(0, 10)}`,
    limit: String(LIMIT),
    offset: String(offset),
  });
  return `${BASE}?${p}`;
}

export async function fetchGbif(since: number, signal?: AbortSignal, opts: { maxPages?: number } = {}): Promise<Sighting[]> {
  const maxPages = opts.maxPages ?? MAX_PAGES;
  const out: Sighting[] = [];
  for (let page = 0; page < maxPages; page++) {
    const res = await fetch(gbifUrl(since, page * LIMIT), { signal });
    if (!res.ok) throw new Error(`GBIF HTTP ${res.status}`);
    const body = await res.json();
    const rows: GbifRecord[] = body.results ?? [];
    for (const r of rows) {
      const s = normalizeGbif(r);
      if (s) out.push(s);
    }
    if (body.endOfRecords || rows.length < LIMIT) break;
  }
  return out;
}

import { describe, expect, it } from 'vitest';
import { normalizeAcartia, parseAcartiaTime } from '../sources/acartia';
import { normalizeINat } from '../sources/inaturalist';
import { normalizeObis } from '../sources/obis';
import { INATURALIST_DATASET_KEY, normalizeGbif } from '../sources/gbif';
import { boutsToSightings } from '../sources/orcasound';

describe('Acartia', () => {
  it('parses its UTC timestamp format', () => {
    expect(parseAcartiaTime('2021-11-19 19:54:37')).toBe(Date.UTC(2021, 10, 19, 19, 54, 37));
  });
  it('normalizes a record and drops out-of-region ones', () => {
    const s = normalizeAcartia({
      type: 'Southern Resident Killer Whale',
      created: '2025-08-01 18:00:00',
      latitude: '47.6',
      longitude: '-122.45',
      trusted: 1,
      ssemmi_id: 'ORCANETWORK1',
      no_sighted: 6,
      data_source_comments: 'Js northbound<br>J35 seen',
      data_source_entity: 'Orca Network',
    })!;
    expect(s.species).toBe('orca');
    expect(s.pods).toEqual(['J']);
    expect(s.individuals).toEqual(['J35']);
    expect(s.verified).toBe(true);
    expect(s.comments).toBe('Js northbound\nJ35 seen');
    expect(normalizeAcartia({ type: 'Humpback', created: '2025-08-01 18:00:00', latitude: 34.3, longitude: -119.8 })).toBeNull();
  });
});

describe('iNaturalist', () => {
  it('normalizes an observation', () => {
    const s = normalizeINat({
      id: 123,
      time_observed_at: '2025-07-04T10:00:00-07:00',
      geojson: { coordinates: [-122.5, 47.7] },
      taxon: { name: 'Megaptera novaeangliae', preferred_common_name: 'Humpback Whale' },
      quality_grade: 'research',
      photos: [{ url: 'https://x/square.jpg' }],
      user: { login: 'obs' },
    })!;
    expect(s.species).toBe('humpback');
    expect(s.lat).toBe(47.7);
    expect(s.verified).toBe(true);
    expect(s.photoUrl).toBe('https://x/small.jpg');
  });
});

describe('OBIS', () => {
  it('normalizes a record with a date range', () => {
    const s = normalizeObis({
      id: 'abc',
      decimalLatitude: 48.5,
      decimalLongitude: -123.1,
      eventDate: '2019-06-01/2019-06-02',
      scientificName: 'Phocoena phocoena',
    })!;
    expect(s.species).toBe('harbor-porpoise');
    expect(s.time).toBe(Date.parse('2019-06-01'));
  });
});

describe('GBIF', () => {
  it('normalizes a Happywhale record and reads its packed remarks', () => {
    const s = normalizeGbif({
      gbifID: '6194274313',
      datasetKey: 'e0da2d53-86f0-440c-a11a-42ffb0b3fd3e',
      datasetName: 'Happywhale - Killer whale in North Pacific Ocean',
      decimalLatitude: 48.447245,
      decimalLongitude: -122.947482,
      eventDate: '2026-01-24T14:15:23',
      scientificName: 'Orcinus orca (Linnaeus, 1758)',
      vernacularName: 'Killer whale',
      individualCount: 1,
      catalogNumber: 'https://happywhale.com/individual/37117;enc=631967',
      occurrenceRemarks:
        'Photo identification; {"catalog_number":"https://happywhale.com/individual/37117;enc=631967","organism_name":"Spouter (Bigg\'s KW)","occurrence_remarks":"(no remarks)"}',
    })!;
    expect(s.id).toBe('gbif:6194274313');
    expect(s.species).toBe('orca');
    expect(s.ecotype).toBe('biggs');
    expect(s.count).toBe(1);
    expect(s.url).toBe('https://happywhale.com/individual/37117;enc=631967');
    expect(s.comments).toBe("Known as Spouter (Bigg's KW). Photo identification");
  });
  it("skips GBIF's copy of iNaturalist and out-of-region records", () => {
    const base = { gbifID: '1', decimalLatitude: 47.6, decimalLongitude: -122.4, eventDate: '2025-05-01', scientificName: 'Megaptera novaeangliae' };
    expect(normalizeGbif(base)?.species).toBe('humpback');
    expect(normalizeGbif({ ...base, datasetKey: INATURALIST_DATASET_KEY })).toBeNull();
    expect(normalizeGbif({ ...base, decimalLatitude: 36 })).toBeNull();
  });
});

describe('Orcasound', () => {
  const feeds = new Map([
    ['feed_lab', { id: 'feed_lab', attributes: { name: 'Orcasound Lab', slug: 'orcasound-lab', lat_lng: { lat: 48.558, lng: -123.174 } } }],
    ['feed_pt', { id: 'feed_pt', attributes: { name: 'Port Townsend', slug: 'port-townsend', location_point: { coordinates: [-122.76, 48.136] as [number, number] } } }],
  ]);
  const det = (id: string, feed: string, timestamp: string, description: string | null = null, category = 'whale', source = 'human', visible = true) => ({
    id,
    attributes: { timestamp, category, description, source, visible },
    relationships: { feed: { data: { id: feed, type: 'feed' } } },
  });
  it('folds close reports from one hydrophone into one encounter', () => {
    const out = boutsToSightings(
      [
        det('d1', 'feed_lab', '2026-11-29T18:00:00Z', 'S1 calls'),
        det('d2', 'feed_lab', '2026-11-29T18:10:00Z', 'J pod!'),
        det('d3', 'feed_lab', '2026-11-29T20:00:00Z', 'hb sings'),
        det('d4', 'feed_pt', '2026-11-29T18:05:00Z'),
        det('d5', 'feed_pt', '2026-11-29T18:06:00Z', 'ship', 'vessel'),
      ],
      feeds,
    ).sort((a, b) => a.id.localeCompare(b.id));
    expect(out.map((s) => s.id)).toEqual(['orcasound:d1', 'orcasound:d3', 'orcasound:d4']);
    const [jpod, hb, pt] = out;
    expect(jpod.species).toBe('orca');
    expect(jpod.pods).toEqual(['J']);
    expect(jpod.comments).toBe('2 listener reports of whale sounds at Orcasound Lab: S1 calls · J pod!');
    expect(jpod.url).toBe('https://live.orcasound.net/listen/orcasound-lab');
    expect(hb.species).toBe('humpback');
    expect(pt.species).toBe('other');
    expect([pt.lat, pt.lng]).toEqual([48.136, -122.76]);
  });
  it('keeps OrcaHello AI detections as their own source, apart from listener reports', () => {
    const rows = [
      det('h1', 'feed_lab', '2026-12-04T05:30:00Z', 'calls'),
      det('m1', 'feed_lab', '2026-12-04T05:39:17Z', 'Humpback, moderate vessel noise', 'whale', 'machine'),
      det('m2', 'feed_lab', '2026-12-04T05:58:57Z', 'Whistle', 'whale', 'machine'),
      det('m3', 'feed_lab', '2026-12-04T09:00:00Z', 'hidden', 'whale', 'machine', false),
    ];
    expect(boutsToSightings(rows, feeds).map((s) => s.id)).toEqual(['orcasound:h1']);
    const ai = boutsToSightings(rows, feeds, 'machine');
    expect(ai).toHaveLength(1);
    expect(ai[0]).toMatchObject({ id: 'orcahello:m1', source: 'orcahello', species: 'humpback', verified: false });
    expect(ai[0].comments).toBe('2 AI detections of whale sounds at Orcasound Lab by OrcaHello: Humpback, moderate vessel noise · Whistle');
  });
});

# WhaleTracker

<!-- site-summary:start -->
<!-- This section is this project's card on https://patmendus.com and is copied there daily.
     Keep it true of what's on main: one plain-text summary line (max 160 characters), then 1-6 short bullets.
     See CLAUDE.md ("Site summary"). -->
Live map of whale and orca sightings around Puget Sound, from public reports, hydrophones and AI listening, iNaturalist, Happywhale and scientific datasets.

- See sightings from Orca Network, Whale Alert and partners (via Acartia), iNaturalist, Happywhale (via GBIF), OBIS, Orcasound hydrophone listeners and the OrcaHello AI detector on one map.
- Filter by time range, species, orca ecotype, pod or individual (J pod, J35, T65A and more), and source.
- Scrub or play a timeline, in cumulative or moving-window mode.
- See linked tracks and a simple 3-hour movement prediction for groups on the move.
- Get alerts when whales you pick are within a set drive time or distance by road and ferry, not straight-line distance.
- Sign in with Google or email to follow whales and keep your filters.
<!-- site-summary:end -->

<!-- site-screenshot: docs/screenshot.jpg -->
![Screenshot of WhaleTracker](docs/screenshot.jpg)

**Live site:** https://patmendus.com/WhaleTracker/  
**Android app:** https://github.com/mendus59/WhaleTracker/releases/latest/download/WhaleTracker.apk

Live map of whale and orca sightings around Puget Sound, from public reports
(Orca Network, Whale Alert and partners via [Acartia](https://acartia.io)),
[iNaturalist](https://www.inaturalist.org), whales heard on
[Orcasound](https://live.orcasound.net) hydrophones (by live listeners and by the
[OrcaHello](https://github.com/orcasound/orcahello) AI detector), and scientific and photo-ID
datasets (including Happywhale) in [OBIS](https://obis.org) and [GBIF](https://www.gbif.org).

- Filter by time range, species, orca ecotype, pod or individual (J pod, J35, T65A…), source.
- Scrub or play a timeline, in cumulative or moving-window mode.
- See linked tracks and a simple 3-hour movement prediction for groups on the move.
- Drive-time alerts (Alerts tab): get notified when the species you pick are within a set
  driving time or distance of you or a saved place, with or without ferries, at most once an
  hour per whale or pod.
- Sign in (Google or email) to follow whales and keep your filters.

See [docs/PLAN.md](docs/PLAN.md) for data sources, architecture and the Android roadmap.

## Develop

```bash
npm install
npm run dev     # http://localhost:5173
npm test        # unit tests (parsers, normalisers, tracks, prediction)
npm run build   # type-check + production build into dist/
```

Firebase web config lives in `.env` (public client identifiers, safe to commit).
Put local overrides in `.env.local`.

## Hosting

Every push to `main` builds and deploys to GitHub Pages (`.github/workflows/pages.yml`).
Repo Settings → Pages → Source must be **GitHub Actions**.

## Android app

The web app is wrapped with [Capacitor](https://capacitorjs.com) (`android/`).
`.github/workflows/android.yml` builds a signed APK on every change to `main` and
publishes a GitHub Release `vX.Y.N` (X.Y from `package.json`, N = build number) with:

- `WhaleTracker-vX.Y.N.apk`: the versioned file
- `WhaleTracker.apk`: same build, fixed name, so this link always serves the newest:
  `https://github.com/mendus59/WhaleTracker/releases/latest/download/WhaleTracker.apk`

Pull requests build a debug-signed APK as a workflow artifact, without releasing.
Releases need four repo secrets: `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`,
`ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`. Keep the keystore backed up: every
version must be signed with the same key to install as an update.

To bump the major/minor version, change `version` in `package.json`.
Local build: `npm run android:sync`, then open `android/` in Android Studio.

Google sign-in in the app uses the native Google account picker
(`@capacitor-firebase/authentication`), since Google blocks its web popup inside
app WebViews. It needs `android/app/google-services.json` and the signing key's
SHA-1 registered on the Android app in Firebase (Project settings → Your apps).
Debug-signed PR builds use a random key, so Google sign-in only works in
release-signed APKs.

### Drive-time alerts

Distance is measured by road, ferries included, to the nearest road within 5 km of the
animals, using [Valhalla](https://valhalla.github.io/valhalla/) on the free FOSSGIS server
(OpenStreetMap data, no API key, fair use). Ferry times are crossing times only, without
waiting at the terminal. With "No ferries" on, routes avoid ferries, and the best spot is
confirmed with a full route; if it still needs a ferry, it doesn't count. Results are cached per sighting and per route to keep requests low.

On Android, `@capacitor/background-runner` runs `src/runner/driveAlerts.ts` (built to
`dist/runners/drive-alerts.js`) about every 15 minutes, also while the app is closed, using
the live Acartia feed. While the app is open it checks every 10 minutes with all loaded
sources. Alerts on the move with the app closed need location set to "Allow all the time";
otherwise it uses a saved place, or the last location the app saw (up to 3 hours old).
On the web, checks and browser notifications only happen while the page is open.

`npx tsx scripts/check-routing.ts` (run in CI's dry-run job) checks the routing service live.

## Firebase setup (one time)

1. Firebase console → Authentication → Sign-in method: enable **Google** and **Email/Password**.
   Authentication → Settings → Authorized domains: add `patmendus.com`.
2. Firebase console → Firestore Database → create a database (production mode).
3. Deploy rules and hosting:
   ```bash
   npm i -g firebase-tools && firebase login
   npm run build && firebase deploy --only hosting,firestore:rules
   ```
   The site is then at https://whaletracker-c5440.web.app (add that domain to Auth → Settings → Authorized domains if it isn't there).

## Sightings archive (GitHub Actions)

`.github/workflows/ingest.yml` runs `scripts/ingest.ts`, which collects sightings
from every source and saves them to Firestore `sightings/`. The web app reads that
archive (so history goes past Acartia's 7-day window) and tops it up with live
Acartia reports. Without the archive it falls back to fetching each source live.

- Every 10 minutes: Acartia + iNaturalist + Orcasound, last 2 days.
- Daily: OBIS + GBIF + iNaturalist, last 120 days.
- Manual (Actions → Ingest sightings → Run workflow): any range; the default 1825 days is a 5-year backfill.

One-time setup:

1. Firebase console → Project settings → Service accounts → **Generate new private key**.
2. GitHub repo → Settings → Secrets and variables → Actions → **New repository secret**,
   name `FIREBASE_SERVICE_ACCOUNT`, value = the whole JSON file. Then delete the downloaded file.
3. Run the workflow once by hand for the backfill.

Until the secret exists, scheduled runs skip with a notice. GitHub pauses scheduled
workflows after 60 days without commits; re-enable from the Actions tab if that happens.

Try it locally without writing: `npx tsx scripts/ingest.ts --dry-run --days 7`.

## Data and etiquette

Sightings stay the property of their sources; each record links back to the
original, and source licences are listed in the app. Please keep your distance:
Washington law requires 1,000 yards from Southern Resident orcas.

# Sabio

An owner-controlled, intelligent dashboard for photo frames and other approved
displays.

## Status

The executable **LOCAL PREVIEW** uses the Horizon layout: time and live Fahrenheit
weather in a left sidebar, with one large photograph on the right. Set a US ZIP for
weather and timezone; configure public image URLs for the slideshow. There is no
calendar, agenda, or checklist. The default preview only enables weather/bootstrap
on loopback. An owner-managed Cloudflare deployment uses a real Access application,
D1 database and managed Worker. On 2026-10-23, commit `b929da4` deployed the
owner-initiated pairing flow to the existing Worker without a schema migration.
Unauthenticated production checks confirmed public enrollment/completion routes return
404, admin pairing remains behind Access, cross-origin claims are denied, and an
unknown code cannot create a session. An owner-run pairing succeeded, replay was
denied, and the owner confirmed the notification email arrived; revocation of this new
test session is still pending. The private Google Photos Picker Worker version is now
deployed with private R2 and D1 migrations `0005`/`0006`. Public smoke checks confirm
Access redirects on `/admin` and `/api/admin/photos`, and unauthenticated photo reads
return 401. The owner has not yet completed a real OAuth/import/display test. Access
token lifetime, cleanup, production log review and the frame remain unverified.

The first display target is Firefox Android 68.11.0 on a 1280×800 Android 4.4 frame.
The application should also support approved modern browsers. The old frame remains
an untrusted endpoint; root access and obsolete software are not made safe by login.

## Project boundary

- **This repository:** dashboard UI, Cloudflare backend, browser pairing, device
  access management, and data integrations.
- **[Classic10 Charm frame setup](https://github.com/colbyfayock/classic10-charm-dashboard):**
  frame access, backup/recovery, launcher/navigation setup, device diagnostics, and
  security findings. Its local mock page is a hardware compatibility fixture, not
  the production Sabio application.

## Planned architecture

```text
Weather / selected calendar / other providers
                    |
         Cloudflare Worker + storage
         - Serve compatible frontend
         - Fetch/cache filtered data
         - Keep provider credentials server-side
         - Authorize every private data request
                    |
                  HTTPS
                    |
       Owner-issued pairings for display browsers
```

No always-on home computer, inbound home-network port, or Cloudflare Tunnel is
required. The display needs internet access. Provider requests and selected data
will be handled by Cloudflare; this is cloud hosting, not local-only processing.

Administration belongs on a trusted modern device. The owner generates a one-time
pairing code in `/admin` and enters it on the display within ten minutes. The code is
a bearer secret and only the newest owner-issued code stays valid; generate it only
while pairing a display you control. A successful claim creates a revocable browser
session that stays active while it keeps checking in. Pairing identifies a browser
credential, **not cryptographic proof of a physical device**. Main provider credentials
never belong on the frame.

See [architecture](docs/architecture.md), [access control](docs/access-control.md),
and [security](SECURITY.md) for implementation boundaries and reporting guidance.

## Free-tier target

Design for Cloudflare Workers Free and D1 free allocations. As checked on
2026-10-20, Workers Free includes 100,000 requests/day and 10 ms CPU per invocation.
One combined display-data poll per minute is 1,440 requests/day per device, before
other traffic. Authentication/storage operations, abuse, CPU, and upstream limits
also matter; remaining on the free tier is a target, not an unlimited-use guarantee.

- [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/)
- [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/)

Stay on the Free plan unless the owner explicitly approves otherwise. API providers
and optional domain registration may have separate costs. The owner-approved initial
deployment created one Worker, one D1 database, one admin-only Access application and
one reusable owner policy. No paid upgrade or billing change was made by the deployment.

## Development direction

- TypeScript and ES modules for server code; pinned pnpm tooling.
- Standards-based display UI with an explicit Firefox 68 build/runtime target.
- Mock/public data first; no sensitive account sessions on the legacy frame.
- Test authentication, denial, pairing-code expiry, revocation, and private-cache
  behavior before adding personal integrations or publishing private endpoints.

### Local CLI setup

Use Node.js 22.13 or newer and the pinned pnpm 10.23.0. From this repository:

```sh
pnpm install --frozen-lockfile
WRANGLER_SEND_METRICS=false pnpm wrangler --version
```

Wrangler is an exact-pinned development dependency (`4.151.3`), not a global install.
The lockfile pins dependencies/integrities; only the `esbuild` and `workerd` dependency
build scripts are allowed by the pnpm package configuration. The command above opts
out of optional Wrangler metrics for that invocation.

Read-only authentication check:

```sh
WRANGLER_SEND_METRICS=false pnpm wrangler whoami
```

`whoami` can print account/email identifiers; keep its output private. Wrangler login
is managed locally. Account authentication does not itself authorize cloud changes.
There is no automatic public-repo deployment script; owner-local production configuration
is kept under ignored `private/` storage. `pnpm build:worker` remains a local packaging
dry run, not a deployment. Additional cloud changes still require an agreed scope.

## Local development

Run `pnpm install --frozen-lockfile`, then `pnpm check` for generated local types,
Worker and frontend typechecks, build, and Node tests. `pnpm dev` builds and starts
Wrangler locally on `127.0.0.1:8787`; Worker changes are handled by Wrangler, but
frontend edits require `pnpm build` again. The build refuses unexpected files in
`dist` rather than deleting them. Public examples must never contain private account
data; the only approved location submission is the ZIP5 weather request described below.

```sh
pnpm check
pnpm dev
# Open http://127.0.0.1:8787 on this computer.
```

To review the TanStack Start owner admin UI without live Access, credentials, or private data, run
`pnpm preview:admin` and open `http://127.0.0.1:8799/admin`. This separate synthetic
fixture binds only to loopback, keeps state in memory, and is not part of the Worker or
production authentication path. In the fixture, **Import selected photos** adds three
synthetic photo records; there's no need to open the external Picker link.

The clock uses browser-local time until a weather response supplies the selected
ZIP's validated IANA timezone. The UI labels this fallback explicitly; after a
successful lookup, the clock, date, and automatic theme use that timezone, including
daylight saving time. A failed refresh for the same ZIP retains the resolved timezone;
changing/resetting the ZIP clears it. The timezone is currently in memory: an offline
reload falls back to labeled browser time until a lookup succeeds again.

The display starts with an evergreen Christmas theme, a countdown to December 25
in the display's timezone, and a Santa hat and lighted garland at the wordmark.
To return to the usual day/night appearance, open the **sabio** wordmark menu
and turn off **Christmas theme**.
The choice is saved only in that browser and leaves the slideshow and weather
unchanged.

`/health` is public and identifies this as a preview without authentication.
The old `/api/demo` endpoint has been removed. Weather loads through `POST /api/weather` when a ZIP is
saved, refreshes every 10 minutes, and retries with backoff up to 30 minutes. It has
its own 12-second browser timeout, shows timestamps/stale status, and does not fall
back to sample weather. In preview, `/api/display` returns 401 and pairing/admin
remain unavailable. Preview bootstrap/weather refuse non-loopback origins. Managed
mode requires complete origin/owner configuration and D1; valid display sessions
are required for weather, with server-side revocation and abuse limits. Unknown
API/static routes return 404 before asset fallback. The managed path is locally
tested, not a claim of deployed security or approval for private integrations.
The display shows the current temperature and a local weather-condition icon; clear
and partly-clear conditions use moon variants at night. Daily high and low appear as a
small vertical stack after the icon.

### Local access-control testing

The checked-in D1 ID is an all-zero **local placeholder**, not a provisioned database.
`remote: false` selects local development storage; it is not a deployment guard by
itself. `APP_MODE=preview`, empty owner variables, disabled public preview URLs and
non-loopback preview denial keep the checked-in app unconfigured for public use.

```sh
pnpm db:migrate:local
pnpm check
```

The migration command explicitly targets local state. Tests also run the actual
schema against SQLite and isolated, nonpersistent local D1 with remote bindings
disabled. No test calls Cloudflare account APIs or needs a real owner login.
See [access control](docs/access-control.md) before configuring managed mode.

### Photos and appearance

- New displays use the built-in public sample photos, with a 10-minute hold and a
  1.2-second transition. The old built-in 20-second sample default upgrades to 10 minutes.
- Tap the left or right half of the photo to move backward or forward. There are no
  on-photo Pause/Next/source controls and no source editor in Display options. Existing
  browser-local preferences under `sabio.photos.v1` remain honored; a personalized or
  dynamic source is future work.
- Existing photo URLs and hold values are browser-local, not secrets or authenticated
  settings. Image hosts receive ordinary network metadata; referrers are suppressed.
  The local preview continues to load these sources directly. In managed mode, owner
  administration can import up to 25 explicitly selected Google Photos stills per
  session as a snapshot; it does not import or continuously sync a whole album. More
  can be added with another Picker session. Video files are rejected.
- Managed photos are stored in a non-public R2 bucket and delivered only through Worker
  routes after owner or paired-display authentication. The Worker stores no public image
  URLs or Google `baseUrl`s. The refresh token is encrypted in D1 until Google Photos is
  disconnected; per-import access tokens, session IDs and picker URIs are encrypted and
  deleted on completion/expiry. **Disconnect Google Photos** revokes the Google token
  and clears any active Picker session, but leaves already-imported photos in Sabio. A
  display receives renderable image bytes, and Cloudflare account administrators retain
  provider-level access. Local development uses R2's local emulator (`remote: false`).
  Production R2, migrations `0005`/`0006` and the Worker version are deployed; real
  owner OAuth/photo/display validation is still pending.
- Imports are bounded to 25 items and 50 MiB per session, 8 MiB per image, 100 photos and
  an 8 GiB application storage ceiling. These limits do not guarantee account-wide usage
  stays free; confirm current R2/Workers billing controls before any live setup.
- Use reasonably sized JPEGs (about 1200 pixels wide) for the frame. Source count and
  URL length are bounded, but image host availability and decoded image size are not
  controlled by Sabio. HTTPS/no-login/local-address checks are syntax checks, not a
  guarantee about DNS or redirects. Do not use sensitive links or access tokens.
- Two image layers preload a replacement before fading. Failed images are skipped;
  if every source fails, the last good image remains and retries are bounded. Hidden
  pages stop rotation; reduced-motion users get immediate transitions.
- Appearance switches automatically: light 07:00–18:59 and dark 19:00–06:59 in the
  displayed timezone, not sunrise/sunset. There is no appearance selector or stored
  manual appearance preference.
- ZIP and fullscreen controls, weather refresh, and last-updated status are grouped in
  Display options opened by tapping `sabio`. Required Open-Meteo, GeoNames and CC BY 4.0
  attribution is also there; photo-source captions are not displayed.
- Blocked browser storage produces visible visit-only notices instead of breaking
  the dashboard. Settings do not sync between browsers. Fullscreen requires a gesture.

### Owner display details

The protected owner session list lets the owner assign an optional display name, such
as “Living room frame”. The name is only an organizational label—not identity,
authentication or device attestation. It is stored on that display's D1 record; clear
the field to remove it. Names are limited to 80 characters, reject markup/control
characters, and are rendered as plain text. Revoked sessions remain in a collapsed
**Show revoked sessions** history until normal expiration; they show a revocation time
and have no active rename/revoke controls.

The session list also shows an approximate device category, parsed browser/OS version,
and last check-in. Those labels come from the User-Agent header, can be spoofed, and
are not hardware identity or an authorization factor; the raw header, IP address,
model and serial are not stored. Check-in details update at most every five minutes.

After a successful managed weather lookup, Sabio stores the last resolved city/region,
timezone and timestamp on that display's D1 record for the owner list. It does not store
the submitted ZIP, forecast coordinates, GPS or IP-derived location for this purpose.
The value is a **last weather area**, not a physical/current-location claim, and remains
as historical context after ZIP reset or failed weather lookups. It expires with the
  display record. Only the authenticated owner admin list can read it; it is not returned
  to displays as extra metadata. Treat this as location-related owner data. These fields
  are now deployed in D1 migration 0002; existing browsers populate them on their next
  managed bootstrap and successful weather lookup without re-pairing. Display names
  are now deployed in additive migration 0003.

### Weather ZIP code

Use **Set ZIP code** on the weather card to enter a US ZIP code: five digits or
ZIP+4. Leading zeros are preserved. The choice stays in this browser's local storage
and survives refreshes; **Change ZIP code** reopens the editor, and **Reset ZIP code**
removes only Sabio's location preference.
If browser storage is unavailable, the UI explains that the choice lasts only for
the current visit. Cancel/Escape leave the saved choice unchanged.

Saving a ZIP requests live weather. The browser stores the entered value locally
and sends only its first five digits in the JSON body of
`POST /api/weather` (not the URL). The Worker geocodes through Open-Meteo, requires an
exact US postcode match, then requests a Fahrenheit forecast. It validates provider
responses and freshness, and uses a best-effort 10-minute public cache keyed by a
SHA-256 hash of the ZIP5. That hash is not anonymous or secret. The Worker has no
cookies, authentication, calendar access, or private-user records on this route.

Open-Meteo receives the ZIP5 for geocoding and the resulting coordinates for forecast
requests, along with ordinary network metadata. Local development requests originate
from the Mac; cloud hosting is not a promise of anonymity. Its terms state that
provider logs may retain coordinates for up to 90 days:
[Open-Meteo terms](https://open-meteo.com/en/terms). The current free API is for
non-commercial use, subject to published request limits (10,000/day, 5,000/hour,
600/minute); commercial use requires an appropriate paid plan and separate owner
approval. Open-Meteo data uses CC BY 4.0; GeoNames attribution is shown in the UI.
No API key is used. Provider/cache availability is best effort, not guaranteed.

No GPS is requested. Browser-local storage is not secret storage or protection from
root access to the display. Old city-label records are not interpreted as ZIP codes;
explicitly saving replaces the owned record with the ZIP schema, and Reset removes it.

### Validation status

- Node tests cover owner JWT signature/claims, owner-issued one-time pairing, code
  expiry and invalidation, replay/concurrent-claim denial, revocation, CSRF, rate
  limits, routing/denial, response policy, weather provider/request/cache and timezone
  validation, text-only rendering, weather backoff/timeouts/offline recovery, photo
  preferences/loading/races/retries, timezone/DST/theme boundaries, and fullscreen
  state/error handling. Cleanup regression tests assert that invalid display
  credentials, invalid/replayed pairing claims and rejected/rate-limited requests
  trigger no cleanup batches, and that cleanup and bootstrap-polling stay bounded.
  These are unit tests, not old-browser emulation.
- ZIP tests cover ZIP5/ZIP+4 syntax, leading zeros, old city-record handling, storage
  errors, persistence across refresh, cancel/reset/focus, and the location request flow.
- Actual local `workerd` smoke checks passed for asset/API/error routes, including a
  live weather response for a public reference ZIP (not an owner's location).
- Horizon was checked in local Chromium at 1280×800 in both themes and at 390 pixels.
  Browser checks cover sample image loading, pause/next, URL validation, photo settings
  across reload, focus restoration, ZIP entry, and mocked weather/timezone rendering.
  Axe checks report zero violations for both themes, the photo dialog, mock admin UI
  and pairing gate; the gate has one manual contrast incomplete. This is not a
  complete accessibility certification or evidence of old-browser compatibility.
- Initial managed deployment checks passed for HTTPS shell/headers, bootstrap denial,
  forged-session rejection, protected admin redirects, CSRF rejection, the prior
  pending-enrollment flow and private-file/static-fallback denial. After deploying
  owner-initiated pairing, remote smoke checks verified the removed routes, Access gate,
  cross-origin denial and invalid-code denial. An owner-run claim loaded the dashboard;
  replay returned 401 and the owner reported the notification email arrived. This new
  session is awaiting owner revocation. These are observed checks, not an independent
  audit. Access TTL, the first scheduled cleanup and frame/Firefox-68 validation remain
  unverified.
- Local D1 migration/test coverage and metadata unit/Worker integration tests cover
  coarse device labels, 5-minute update limits, weather-area timestamping, and excluding
  ZIPs/coordinates/raw User-Agent from stored/displayed details. Metadata feature has
  not yet been migrated/deployed to the production database.
- Admin sessions now show a coarse browser/OS/device-category heuristic updated on
  bootstrap at most every five minutes, and the last city/region successfully resolved
  for weather with its IANA timezone and resolution time. No raw User-Agent, model,
  serial, IP geolocation, GPS, ZIP, or coordinates are stored for these descriptions.
  UA labels are spoofable; they are not identity or device attestation. The last weather
  area is retained as a historical last-resolved value (for example, after ZIP reset)
  so the admin does not imply it is the device's physical/current location. Visible note
  on admin clarifies this. This adds browser-category and approximate location metadata
  to D1, not private photo or account data.
- A coordinated, comprehensive security review of the Sabio service/deployment and
  frame/device OS, root ADB, browser, network, recovery and data-handling boundaries is
  backlog work. It has not been completed and these functional tests are not that audit.
- `pnpm build:worker` packages successfully without upload. GitHub Actions runs the
  install/check/dry-run sequence without Cloudflare credentials or deployment steps.

See the [release runbook](docs/releasing.md) for the remaining production gates.
The requested comprehensive Sabio-plus-frame security audit is backlog work and has
not been completed; see the [access-control/security boundary notes](docs/access-control.md).

## License

[MIT](LICENSE)

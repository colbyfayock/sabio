# Release runbook

The checked-in default remains a **local preview**. The owner-managed Worker now runs
owner-initiated pairing (deployed 2026-10-23); production revocation of the test session
and frame validation are pending. This runbook records release gates, not permission to
make further deployments or create resources. The intended release is a single-owner
Horizon dashboard with ZIP-driven Fahrenheit weather/time and owner-issued display
pairings. Google Photos Picker imports are deployed as explicit still-photo snapshots;
the owner-run OAuth/import/display flow and frame test remain unverified. There is no
calendar/task integration or automatic whole-album sync.

## Initial deployment status

The first explicitly approved Free-only batch created the Worker, D1 database and
owner-only Access policy. Deployment hostnames, routes, resource/version IDs and
setup credentials belong in the ignored owner-local `private/` directory. The token
is never a Worker binding or frontend variable. The public local config is unchanged.
No paid upgrade or unrelated Access/network rule was applied.

Remote checks of the earlier flow passed: HTTPS shell/security headers, managed
bootstrap, unapproved weather/display denial, forged cookie rejection, owner-path login
redirects, CSRF denial, pending enrollment and private-path 404s. The new deployment
was smoke-tested for removed public endpoints, Access redirects, cross-origin claim
denial and invalid-code denial. One owner-run pairing loaded the dashboard; replay was
denied and the owner confirmed the notification email arrived. Revocation of that test
session remains pending. Keep all intended routes in the production config and
verify HTTPS, bootstrap, display denial and Access redirects on each managed origin
after deployment. Hardware remains a gate.
The first release has no earlier good deployed version to roll back to; do not assume
an untested code rollback or database recovery procedure has been proven.

Additive `0002_display_details.sql` and `0003_display_names.sql` with matching Worker/
static assets are deployed. Existing displays keep their session and fill in metadata
at the next bootstrap and successful weather lookup. Owners can assign a display
nickname. No raw UA, ZIP, coordinates, GPS or IP-derived location is stored for these
features. See the admin metadata disclosure in [security](../SECURITY.md).

Additive `0004_access_cleanup_indexes.sql` is applied and the Worker now runs the
bounded cleanup batch on a `*/15` cron schedule. Keep the managed origin allowlist
in the production config and deny unlisted origins.

Private Google Photos imports are deployed to the existing Worker. Production bucket
`sabio-private-photos` is bound only to the Worker, `r2.dev` is disabled, and additive
migrations `0005_private_photos.sql` and `0006_google_photo_connection.sql` are applied.
The existing production client ID and secrets are bound to the active version. The app
requests only `photospicker.mediaitems.readonly`, encrypts the refresh token in D1, and
offers **Disconnect Google Photos**; already imported photos remain in R2 after
disconnect. The owner searches for an album and explicitly selects up to 25 photos per
snapshot import; it does not sync albums continuously. While Google's OAuth app is in
Testing, refresh tokens can expire after seven days, after which Sabio offers reconnect.

Production smoke checks pass for the public shell/health, Access redirects on `/admin`
and `/api/admin/photos`, and unauthenticated photo-list denial. No real owner OAuth
callback, Picker selection/import, paired-display image load, deletion/revocation browser
test or frame test has yet been completed. A strict regular deploy found route/config
drift, so this release used Wrangler Versions and left routes/triggers unchanged. Reconcile
that drift before a future standard deploy. The active version also includes the existing
uncommitted Horizon UI/weather refinements. No commit, paid-plan change or DNS change was
made.

For future OAuth clients, use the Google Photos **Picker API** (not the separate Google
Picker UI API), a Web application client, and exact HTTPS callback
`<APP_ORIGIN>/api/admin/photos/callback`. Keep Client IDs as Worker vars and secrets out of
source control. Maintain private-only bucket access and verify account usage controls.

The managed admission bindings are `PUBLIC_ADMISSION_CLIENT`,
`PUBLIC_ADMISSION_GLOBAL` and `OWNER_ADMISSION_CLIENT`. The next managed deployment
must carry all three in its production config, using account-unique namespace IDs,
and reconcile the production cron with the checked-in five-minute cadence. The public client check
must run before the public aggregate check; owner preverification has no shared
aggregate namespace, and verified owner D1 accounting keeps a separate reserved
revocation budget. Workers native rate limits are approximate per Cloudflare
location/POP rather than account-global, so release review must measure expected
distributed traffic and confirm no alternate origin bypasses Cloudflare or the
Access policy. `CF-Connecting-IP` and the Access assertion are trusted only on
requests that traverse the intended Cloudflare path.

Owner-initiated pairing reuses the existing enrollment table and requires no new
migration. Existing display sessions remain valid. Legacy display-initiated pending
rows are deliberately not claimable by the new route and expire through normal cleanup;
those browsers must be paired again.

Rolling display sessions are deployed as of 2026-10-22; the Worker version is recorded
privately. Active displays renew the seven-day idle window at most once per day and
receive a replacement cookie. Optional owner email notifications are implemented and
enabled in the owner deployment: the private production config has a `send_email`
binding and `NOTIFY_FROM_EMAIL`. The public preview config has neither and stays silent.

## Local verification

From the local shared workspace parent:

```sh
pnpm --dir sabio check
pnpm --dir sabio build:worker
git -C sabio diff --check
git -C sabio status --short
```

When the repository is checked out alone, use the equivalent package commands at
its root. `build:worker` is a packaging dry run, not an upload. Keep preview servers
on loopback. Inspect the output allowlist: display/admin HTML, CSS, app/admin JS and favicon;
no mockups, private settings, captures, secrets, state databases or source maps.

The package manifest scopes an Undici override to the version of Miniflare pinned
by Wrangler. Remove the override once the chosen upstream release resolves an
Undici version that clears the advisory check. Keep the D1 fixture's separate
metadata-fetch flag disabled for repeatable offline checks.

Run `pnpm audit --audit-level=high` when updating dependencies or reviewing a
release. Push and pull request CI keeps the existing typecheck, build, tests and
Worker dry run independent of live advisory-service availability.

Use synthetic data in browser tests. Verify both themes at 1280×800 and a small
viewport; Sabio options open/close; ZIP Save/Cancel/Reset; keyboard focus trapping/
restoration in both dialogs; fullscreen entry/exit from Display options; transparent
left/right photo navigation, ten-minute default hold, reload persistence and broken
source recovery; and weather refresh/timeout/offline/stale behavior. Test timezone/DST
and theme boundaries. There is no photo-source editor in the current UI.
Inspect captures then delete the exact files immediately. Desktop browser tests do
not establish Firefox Android 68 compatibility.

## Access-control gate — implemented locally, deployment verification pending

The code and tests now cover these controls; the real account/policy configuration
and deployed verification remain required. See [access control](access-control.md).

Before making the API publicly reachable:

- Authenticate the owner on a trusted modern browser. A plain forwarded email header
  is not identity verification. If using Cloudflare Access, validate its signed JWT
  issuer, audience, signature and lifetime, and restrict the actual owner identity.
- Store display registrations, session hashes, revocation, bounded pairing state
  and per-display settings in the agreed storage. Decide schema, deletion/retention
  and atomic one-time pairing consumption before running migrations.
- Generate a pairing code only after explicit owner action, only while pairing the
  intended display, and treat it as a bearer secret. Expire codes quickly, keep only
  the newest owner-issued code valid, bound claim attempts and prevent
  replay/concurrent double consumption. Do not restore a public display-initiated
  enrollment/approval path.
- Use scoped Secure/HttpOnly cookies, a documented idle-timeout renewal, and CSRF
  protection. A frame session must not authorize administration or another display.
- Check authorization on every private route, alternate host and encoded-path variant.
  Ensure static fallback and shared caches cannot expose configuration or private data.
- Protect weather usage with agreed authorization and rate/abuse limits, including
  pairing traffic. Origin checks alone are not authentication or rate limiting.
- Prove denial, forgery resistance, expiry, concurrent pairing, revocation and
  cross-display isolation with automated tests and local runtime checks. Storage or
  identity-provider failures must fail closed, not open a preview bypass.
- For private photos, verify owner-only OAuth state/callback handling, encrypted
  refresh-token storage, refresh/reconnect behavior, Google token revocation on
  disconnect, active Picker cleanup and retention of imported R2 objects. Verify bounded
  still-image import, metadata sanitization, authenticated private R2 delivery,
  cross-origin denial and display-revocation denial. Confirm `r2.dev` and public bucket
  domains are disabled; do not return signed URLs or Google base URLs to clients.

Browser pairing is not hardware attestation. The obsolete/root-accessible frame
can expose everything displayed to it; use only non-sensitive content in this MVP.

### Optional owner email notifications

A notification is sent once, when a display actually claims its session. Its subject
is `[Login] Sabio authentication request`, and it contains the UTC time, display ID, a
coarse browser/OS label, an approximate network location derived from Cloudflare's
request metadata (city/region/country only, not persisted by Sabio) and a dashboard
link. It never contains IP addresses, ZIP codes, precise coordinates, raw User-Agent
strings, cookies, pairing codes or display content. Delivery failures are logged as a
static event and never block or roll back session issuance.

To enable it with a separately approved configuration:

- Verify the owner address as an Email Routing destination in the account.
- Onboard the sender domain for Email Service. On the Workers Free plan, enabling
  Email Routing on the sender domain and sending only to a verified destination is the
  supported no-cost path; sending to arbitrary recipients requires Workers Paid. Do not
  upgrade billing without explicit approval.
- Set `NOTIFY_FROM_EMAIL` to an address on that domain. Notifications use the sender
  display name `Sabio`.
- Add a `send_email` binding named `EMAIL` with `destination_address` set to the owner
  address in the private production configuration only. Do not add it to the public
  preview config.
- Confirm current plan limits and terms. Sending to a verified destination is free on
  Free and Paid plans; arbitrary-recipient sending requires Workers Paid. Do not upgrade
  billing without explicit approval.
- Without the binding or `NOTIFY_FROM_EMAIL`, the Worker silently skips notifications.

## Deployment gate — requires explicit owner scope

Agree on the account, Worker, HTTPS hostname, owner authentication, D1 resources,
allowed Free-plan usage and public/private boundaries. Recheck current provider
terms and account quotas. Do not upgrade billing, connect private sources, authorize
accounts or create resources based only on this document.

After scope is agreed:

1. Recheck the installed Wrangler version/help and current Cloudflare documentation
   for the exact remote operations. Inspect environment inheritance and bindings;
   do not accidentally attach production state to a preview.
2. Provision only the named resources; keep actual IDs, secrets and owner settings
   out of public examples. Generate Env types from the selected configuration.
3. Review migrations, retention and recovery. Back up existing state before changes
   and confirm exactly which environment each migration targets.
4. Set server-side secrets using protected tooling, never chat, command arguments,
   public vars or frontend bundles. Review staged files and packaged artifacts.
5. Review logs, outbound traces and sampling for ZIPs, provider query URLs, cookies,
   pairing codes and personal image URLs. Current traces are deliberately disabled;
   do not enable automatic URL tracing without a redaction review.
6. Repeat local checks and a packaging dry run, then deploy only the approved target.
7. Verify HTTPS assets, owner-authenticated pairing-code generation, display claim,
   weather, settings, denial, expiry and revocation against the actual deployed routes
   from paired and unpaired browsers. Confirm the code expires and cannot be replayed.
   Do not call a deployment secure just because its homepage loads.

The display must work without an always-on Mac or an inbound home-network service.
Public image hosts and the weather provider still receive their respective requests.

### GitHub Actions production release

The [production workflow](../.github/workflows/production.yml) runs only from
`main`. Push-triggered releases are off unless the repository variable
`SABIO_PRODUCTION_DEPLOY_ENABLED` is set to `true`. Before enabling them:

1. Reconcile the managed config with production: confirm the existing Worker,
   routes, cron, resource bindings, and all three admission namespaces. Review
   any schema changes separately; this workflow does not apply migrations.
2. Create a GitHub `production` environment restricted to `main`, and keep a
   required reviewer for the first release. Set `CLOUDFLARE_API_TOKEN` using an
   account-scoped Workers deploy token and `SABIO_PRODUCTION_CONFIG` using the
   reviewed Wrangler JSON for that Worker. Keep runtime secret values in
   Cloudflare, not in the Wrangler JSON or Git. The config must use
   `../src/index.ts` and `../dist` relative to the generated file in `private/`.
3. Manually run **production release** from `main`. It checks the code, uploads a
   Worker version, promotes it without editing routes or triggers, and compares
   the served assets and unauthenticated display behavior. Verify the paired
   frame separately before enabling automatic pushes. Keep or remove required
   review according to whether each subsequent release needs approval.

If checks fail after promotion, disable automatic releases and inspect
production. If rollback is needed, use the existing Worker deployment history
to identify the previously active version and promote it through Wrangler
Versions after confirming the target and current traffic. Version rollback does
not reverse database or other resource changes.

## Frame acceptance — separate approved device batch

The frame can stay powered down until a deployed release is ready. The separate
[frame project](../../classic10-charm-dashboard/) owns identity verification,
connection/cleanup, package state and device approval procedures.

Validate Firefox 68 rendering, HTTPS/API support, touch and fullscreen, photo memory
use across an extended run, network loss/recovery, browser restart with saved settings,
and deployed revocation. Check Home/navigation and package states after power-up.
No firmware, USB, root or launcher changes are required by the app release itself.

## Coordinated security audit backlog

Owner requested a comprehensive audit of both deployed Sabio and the physical frame.
It must cover application routes/Access/D1/cache/logging/metadata/photo providers,
owner and display sessions/revocation, plus Android 4.4/Firefox 68, unauthenticated
root ADB, installed apps/permissions, home-network isolation/egress, updates and
USB/recovery. Produce a joined threat model, findings/severity, actionable mitigations
and verified retests. The requested device-side validation requires its own approved,
owner-present batch and existing safety/recovery gates. Do not start that audit by
connecting to/scanning the frame, capturing traffic, changing settings or adding
private account data; this backlog entry authorizes none of those operations.

## Rollback and recovery

Record the previous good Worker version and schema compatibility before release.
A Worker code rollback does **not** restore database contents or undo migrations.
Prefer backward-compatible schema changes and rehearse data recovery separately.

For a separately approved restore, gate managed traffic on every origin and allow
in-flight requests to finish before restoring or changing the database binding.
Keep the gate in place while validating the target database and schema, including
any additive migrations required by the version that will serve traffic. With
the gate still closed, apply
[`invalidate-restored-display-credentials.sql`](../scripts/invalidate-restored-display-credentials.sql)
to that restored database. It expires outstanding codes, preserves existing
revocation timestamps, revokes the remaining displays, and deletes session
credential hashes. Displays must pair again after recovery.

Verify that there are zero display session rows, zero display rows with a
`NULL` `revoked_at`, and zero pending or approved enrollment rows with a
nonzero expiry or a populated code or pending hash. The script is safe to retry
while all managed traffic is gated. After an interruption, repeat the script and
all three checks before reopening. Rehearse the procedure using synthetic data
and confirm previously issued credentials remain denied and new enrollment works.
Keep the verified version, database identity, and result in private release records.

If authorization fails or sensitive data is exposed, disable affected routes/access,
revoke compromised sessions or credentials, and inspect sanitized diagnostics. Do
not bypass authentication to restore a working-looking dashboard. Disabling access,
rolling back cloud code and restoring data are separate scoped operations.

References: [architecture](architecture.md), [security](../SECURITY.md),
[Wrangler commands](https://developers.cloudflare.com/workers/wrangler/commands/),
[rollback limitations](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/).

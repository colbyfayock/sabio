import { boundedJson } from './weather';
import { describeBrowser } from './display-metadata';

interface CountRow {
  count: number;
}

interface DisplayRow {
  id: string;
  name: string | null;
  createdAt: number;
  expiresAt: number;
  revokedAt: number | null;
  sessionExpiresAt: number | null;
  enrollmentStatus: string;
  deviceType: string;
  browserLabel: string | null;
  osLabel: string | null;
  lastSeenAt: number | null;
  weatherLocation: string | null;
  weatherTimeZone: string | null;
  weatherLocationAt: number | null;
}

// Fixed page size keeps both response size and query results bounded.
const LIST_PAGE_SIZE = 100;
type ListScope = 'active' | 'history';
function listOptions(url: URL): { scope: ListScope; cursor: { at: number; id: string } | null } | null {
  if (url.search.length > 200) return null;
  const keys = Array.from(url.searchParams.keys());
  if ((url.search && !/^\?(?:scope|cursor)=[^&]+(?:&(?:scope|cursor)=[^&]+)*$/.test(url.search)) ||
      keys.some((key) => key !== 'scope' && key !== 'cursor') ||
      new Set(keys).size !== keys.length || (url.href.includes('?') && !url.search)) return null;
  const scope = url.searchParams.get('scope') ?? 'active';
  if (scope !== 'active' && scope !== 'history') return null;
  const raw = url.searchParams.get('cursor');
  if (raw === null) return { scope, cursor: null };
  const match = /^v1:(active|history):(0|[1-9][0-9]{0,15}):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.exec(raw);
  if (!match || match[1] !== scope || !Number.isSafeInteger(Number(match[2]))) return null;
  return { scope, cursor: { at: Number(match[2]), id: match[3] } };
}

const DISPLAY_COOKIE = '__Host-sabio_display';
const PAIRING_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PAIRING_LENGTH = 10;
const MAX_BODY_BYTES = 512;
const PAIRING_SECONDS = 10 * 60;
// A display session stays valid while it keeps checking in. Renewal is a sliding
// idle window: seven days without an authenticated request requires pairing again.
const SESSION_IDLE_SECONDS = 7 * 24 * 60 * 60;
const SESSION_RENEW_SECONDS = 24 * 60 * 60;
const RATE_MINUTE_SECONDS = 60;

function json(value: object, status = 200, headers: HeadersInit = {}, setCookies: string[] = []): Response {
  const responseHeaders = new Headers({
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8',
  });
  new Headers(headers).forEach((headerValue, name) => responseHeaders.set(name, headerValue));
  for (const value of setCookies) responseHeaders.append('Set-Cookie', value);
  return new Response(JSON.stringify(value), {
    status,
    headers: responseHeaders,
  });
}

function errorResponse(status: number, error: string, headers: HeadersInit = {}): Response {
  return json({ error }, status, headers);
}

function validCanonicalOrigin(value: string): URL | null {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:' || parsed.origin !== value || parsed.username || parsed.password) return null;
    return parsed;
  } catch {
    return null;
  }
}

function isAccessPath(path: string): boolean {
  return path === '/api/enrollment'
    || path.startsWith('/api/enrollment/')
    || path === '/api/admin'
    || path.startsWith('/api/admin/')
    || path === '/api/display'
    || path.startsWith('/api/display/');
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

function randomBytes(size: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(size));
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function opaqueToken(): string {
  return hex(randomBytes(32));
}

function pairingCode(): string {
  let code = '';
  while (code.length < PAIRING_LENGTH) {
    for (const byte of randomBytes(16)) {
      // Reject the top 32 values so reducing a byte to 5 bits is unbiased.
      if (byte >= 224) continue;
      code += PAIRING_ALPHABET[byte & 31];
      if (code.length === PAIRING_LENGTH) break;
    }
  }
  return code;
}

async function hash(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return hex(new Uint8Array(digest));
}

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get('Cookie');
  if (!header) return null;
  let found: string | null = null;
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() !== name) continue;
    if (found !== null) return null;
    const value = part.slice(separator + 1).trim();
    if (!/^[a-f0-9]{64}$/.test(value)) return null;
    found = value;
  }
  return found;
}

function cookie(name: string, value: string, maxAge: number): string {
  return `${name}=${value}; Max-Age=${maxAge}; Path=/; Secure; HttpOnly; SameSite=Strict`;
}

async function readSingleStringBody(request: Request): Promise<Record<string, string> | null> {
  const contentType = request.headers.get('Content-Type') ?? '';
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(contentType.trim())) return null;
  const length = request.headers.get('Content-Length');
  if (length && (!/^\d+$/.test(length) || Number(length) > MAX_BODY_BYTES)) return null;
  if (!request.body) return null;
  try {
    const parsed = await boundedJson(request, MAX_BODY_BYTES);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const object = parsed as Record<string, unknown>;
    if (Object.keys(object).length !== 1) return null;
    const [key] = Object.keys(object);
    if (typeof object[key] !== 'string') return null;
    return { [key]: object[key] as string };
  } catch {
    return null;
  }
}

async function readDisplayNameBody(request: Request): Promise<{ id: string; name: string | null } | null> {
  const contentType = request.headers.get('Content-Type') ?? '';
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(contentType.trim())) return null;
  const length = request.headers.get('Content-Length');
  if (length && (!/^\d+$/.test(length) || Number(length) > MAX_BODY_BYTES)) return null;
  if (!request.body) return null;
  let value: unknown;
  try {
    value = await boundedJson(request, MAX_BODY_BYTES);
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const object = value as Record<string, unknown>;
  if (Object.keys(object).length !== 2 || Object.keys(object).some((key) => !['id', 'name'].includes(key)) ||
      typeof object.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(object.id) ||
      typeof object.name !== 'string' || object.name.length > 80 || /[<>\u0000-\u001f\u007f]/.test(object.name)) return null;
  const name = object.name.trim();
  return { id: object.id, name: name ? name : null };
}

/**
 * Admitted requests do a small housekeeping pass. The scheduled handler can
 * drain more rate windows without adding work to incoming requests.
 */
export async function cleanupExpired(
  db: D1Database,
  now: number = nowSeconds(),
  { scheduled = false }: { scheduled?: boolean } = {},
): Promise<void> {
  await db.batch([
    db.prepare(`DELETE FROM access_enrollments
      WHERE id IN (SELECT id FROM access_enrollments
        WHERE status = 'pending' AND expires_at <= ? LIMIT 25)`).bind(now),
    db.prepare(`UPDATE access_enrollments SET pending_hash = NULL
      WHERE id IN (SELECT id FROM access_enrollments
        WHERE status = 'approved' AND expires_at <= ? AND pending_hash IS NOT NULL LIMIT 25)`).bind(now),
    db.prepare(`DELETE FROM access_display_sessions
      WHERE token_hash IN (SELECT s.token_hash FROM access_display_sessions s
        JOIN access_displays d ON d.id = s.display_id
        WHERE s.expires_at <= ? OR d.expires_at <= ? LIMIT 25)`).bind(now, now),
    db.prepare(`DELETE FROM access_displays
      WHERE id IN (SELECT d.id FROM access_displays d WHERE d.expires_at <= ?
        AND NOT EXISTS (SELECT 1 FROM access_display_sessions s WHERE s.display_id = d.id) LIMIT 25)`).bind(now),
    db.prepare(`DELETE FROM access_enrollments
      WHERE id IN (SELECT e.id FROM access_enrollments e WHERE e.expires_at <= ?
        AND NOT EXISTS (SELECT 1 FROM access_displays d WHERE d.enrollment_id = e.id) LIMIT 25)`).bind(now),
    db.prepare(`DELETE FROM access_rate_limits
      WHERE (bucket_key, window_start) IN (
        SELECT bucket_key, window_start FROM access_rate_limits
        WHERE expires_at <= ? ORDER BY expires_at LIMIT ?
      )`).bind(now, scheduled ? 500 : 50),
  ]);
}

/**
 * Housekeeping for requests that already passed admission and authorization.
 * Failures are swallowed so housekeeping can never change an admitted response.
 */
async function admittedCleanup(db: D1Database, now: number): Promise<void> {
  try {
    await cleanupExpired(db, now);
  } catch {
    // Retention is best effort on request paths; the scheduled handler retries.
  }
}

async function takeRateLimit(
  db: D1Database,
  key: string,
  now: number,
  windowSeconds: number,
  limit: number,
): Promise<boolean> {
  const windowStart = Math.floor(now / windowSeconds) * windowSeconds;
  const row = await db.prepare(`INSERT INTO access_rate_limits (bucket_key, window_start, count, expires_at)
    VALUES (?, ?, 1, ?)
    ON CONFLICT (bucket_key, window_start) DO UPDATE SET
      count = access_rate_limits.count + 1
    WHERE access_rate_limits.count < ?
    RETURNING count`).bind(key, windowStart, windowStart + windowSeconds, limit).first<CountRow>();
  return row !== null && row.count <= limit;
}

async function hasRateBudget(db: D1Database, key: string, now: number, windowSeconds: number, limit: number): Promise<boolean> {
  const row = await db.prepare('SELECT count FROM access_rate_limits WHERE bucket_key = ? AND window_start = ?')
    .bind(key, Math.floor(now / windowSeconds) * windowSeconds).first<CountRow>();
  return row === null || row.count < limit;
}

export function validIp(value: string): { value: string; loopback: boolean } | null {
  const ip = value.trim();
  if (!ip || ip.length > 45 || ip !== value || ip.includes(',') || /[^0-9a-fA-F:.]/.test(ip)) return null;
  if (ip.includes(':')) {
    try {
      const parsed = new URL(`https://[${ip}]/`);
      if (!parsed.hostname.startsWith('[')) return null;
      const normalized = parsed.hostname.slice(1, -1);
      return { value: normalized, loopback: normalized === '::1' };
    } catch {
      return null;
    }
  }
  const parts = ip.split('.');
  if (parts.length !== 4 || parts.some((part) => !/^(0|[1-9]\d{0,2})$/.test(part) || Number(part) > 255)) return null;
  const normalized = parts.map(Number).join('.');
  return { value: normalized, loopback: Number(parts[0]) === 127 };
}

function routeMethod(request: Request, expected: string): Response | null {
  if (request.method === expected) return null;
  return errorResponse(405, 'method_not_allowed', { Allow: expected });
}

function databaseError(): Response {
  return errorResponse(503, 'temporarily_unavailable');
}

/** Handle only access routes. Unrelated requests return null for the caller to route. */
export interface DisplaySessionNotice {
  displayId: string;
  at: number;
  browser: string | null;
  os: string | null;
  location: string | null;
}

/**
 * Coarse, non-persistent location from Cloudflare's request metadata. City, region
 * and country only; never carry IP, postal code or coordinates into the notification.
 */
function requestLocation(request: Request): string | null {
  const cf = (request as Request & { cf?: { city?: unknown; region?: unknown; country?: unknown } }).cf;
  if (!cf) return null;
  const parts = [cf.city, cf.region, cf.country]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map((value) => value.trim().slice(0, 80));
  return parts.length > 0 ? parts.join(', ') : null;
}

export async function handleAccessRequest(
  request: Request,
  db: D1Database,
  verifyAdmin: (request: Request) => Promise<boolean>,
  origin: string,
  notifyDisplay?: (notice: DisplaySessionNotice) => Promise<void>,
  additionalAdminHandler?: (request: Request, route: string, now: number) => Promise<Response | null>,
): Promise<Response | null> {
  let url: URL;
  let decodedPath: string;
  try {
    url = new URL(request.url);
    decodedPath = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  if (!isAccessPath(decodedPath)) return null;

  const canonical = validCanonicalOrigin(origin);
  if (!canonical || url.origin !== canonical.origin) return errorResponse(403, 'origin_not_allowed');
  const requestOrigin = request.headers.get('Origin');
  if (requestOrigin !== null && requestOrigin !== canonical.origin) return errorResponse(403, 'origin_not_allowed');
  const queryRoutes = new Set(['/api/admin/photos/callback', '/api/admin/photos/status']);
  const listing = decodedPath === '/api/admin/displays' ? listOptions(url) : null;
  if (url.hash || (decodedPath === '/api/admin/displays'
    ? !listing
    : (!queryRoutes.has(decodedPath) && (url.search || url.href.includes('?'))))) {
    return errorResponse(400, 'invalid_request');
  }
  if (decodedPath !== url.pathname) return errorResponse(400, 'invalid_request');

  const route = decodedPath;
  const isMutation = request.method === 'POST'
    && ['/api/enrollment/claim', '/api/admin/pairing', '/api/admin/revoke', '/api/admin/label',
      '/api/admin/photos/connect', '/api/admin/photos/import', '/api/admin/photos/cancel',
      '/api/admin/photos/delete', '/api/admin/photos/reorder', '/api/admin/photos/disconnect'].includes(route);
  if (isMutation && request.headers.get('Origin') !== canonical.origin) {
    return errorResponse(403, 'origin_not_allowed');
  }

  const knownRoutes: Record<string, string> = {
    '/api/enrollment/claim': 'POST',
    '/api/admin/displays': 'GET',
    '/api/admin/pairing': 'POST',
    '/api/admin/revoke': 'POST',
    '/api/admin/label': 'POST',
    '/api/admin/photos': 'GET',
    '/api/admin/photos/connect': 'POST',
    '/api/admin/photos/callback': 'GET',
    '/api/admin/photos/status': 'GET',
    '/api/admin/photos/import': 'POST',
    '/api/admin/photos/cancel': 'POST',
    '/api/admin/photos/delete': 'POST',
    '/api/admin/photos/reorder': 'POST',
    '/api/admin/photos/disconnect': 'POST',
    '/api/display': 'GET',
  };
  const expectedMethod = knownRoutes[route];
  if (!expectedMethod) return errorResponse(404, 'not_found');
  const methodError = routeMethod(request, expectedMethod);
  if (methodError) return methodError;

  if (route === '/api/admin/photos/callback') {
    const allowed = new Set(['code', 'state', 'scope', 'authuser', 'prompt', 'iss', 'error', 'error_description']);
    for (const key of url.searchParams.keys()) {
      if (!allowed.has(key) || url.searchParams.getAll(key).length !== 1 || (url.searchParams.get(key) || '').length > 4096) {
        return errorResponse(400, 'invalid_request');
      }
    }
    if (url.searchParams.has('state') !== Boolean(url.searchParams.get('code') || url.searchParams.get('error'))) {
      return errorResponse(400, 'invalid_request');
    }
    if (url.searchParams.has('iss') && url.searchParams.get('iss') !== 'https://accounts.google.com') {
      return errorResponse(400, 'invalid_request');
    }
  } else if (route === '/api/admin/photos/status') {
    if (url.searchParams.size !== 1 || url.searchParams.getAll('id').length !== 1) return errorResponse(400, 'invalid_request');
  }

  if (route === '/api/display') {
    try {
      const session = await readDisplaySession(request, db);
      return session
        ? json({ displayId: session.id, expiresAt: session.expiresAt })
        : errorResponse(401, 'display_access_denied');
    } catch {
      return databaseError();
    }
  }

  try {
    const now = nowSeconds();

    if (route === '/api/enrollment/claim') {
      const body = await readSingleStringBody(request);
      if (!body || typeof body.code !== 'string') return errorResponse(400, 'invalid_request');
      const code = body.code.trim().toUpperCase();
      if (!/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{10}$/.test(code)) {
        return errorResponse(400, 'invalid_request');
      }
      const ipHeader = request.headers.get('CF-Connecting-IP');
      const ip = ipHeader === null ? null : validIp(ipHeader);
      if (!ip) return errorResponse(403, 'origin_not_allowed');
      const ipHash = await hash(`access-ip:${ip.value}`);
      if (!await hasRateBudget(db, 'claim-global', now, RATE_MINUTE_SECONDS, 200)
        || !await takeRateLimit(db, `claim-ip:${ipHash}`, now, RATE_MINUTE_SECONDS, 20)
        || !await takeRateLimit(db, 'claim-global', now, RATE_MINUTE_SECONDS, 200)) {
        return errorResponse(429, 'rate_limited', { 'Retry-After': String(RATE_MINUTE_SECONDS) });
      }

      const codeHash = await hash(`pairing:${code}`);
      const sessionToken = opaqueToken();
      const sessionHash = await hash(`session:${sessionToken}`);
      const claim = crypto.randomUUID();
      const expiresAt = now + SESSION_IDLE_SECONDS;
      const batch = await db.batch<Record<string, unknown>>([
        db.prepare(`UPDATE access_enrollments SET status = 'consumed', consumed_at = ?, consume_claim = ?, code_hash = NULL
          WHERE code_hash = ? AND pending_hash IS NULL AND status = 'pending' AND expires_at > ?
          RETURNING id, display_id`).bind(now, claim, codeHash, now),
        db.prepare(`INSERT INTO access_displays (id, enrollment_id, created_at, expires_at)
          SELECT display_id, id, ?, ? FROM access_enrollments
          WHERE consume_claim = ? AND status = 'consumed'
          RETURNING id`).bind(now, expiresAt, claim),
        db.prepare(`INSERT INTO access_display_sessions (token_hash, display_id, issued_at, expires_at)
          SELECT ?, display_id, ?, ? FROM access_enrollments
          WHERE consume_claim = ? AND status = 'consumed'
          RETURNING token_hash`).bind(sessionHash, now, expiresAt, claim),
      ]);
      if (batch[2]?.results?.length !== 1) return errorResponse(401, 'pairing_denied');
      if (notifyDisplay) {
        const consumed = batch[0]?.results?.[0];
        const displayId = consumed && typeof consumed.display_id === 'string' ? consumed.display_id : null;
        if (displayId) {
          const description = describeBrowser(request.headers.get('User-Agent'));
          try {
            await notifyDisplay({
              displayId,
              at: now,
              browser: description.browser,
              os: description.os,
              location: requestLocation(request),
            });
          } catch {
            // A notification failure must never undo an issued session.
          }
        }
      }
      await admittedCleanup(db, now);
      return json({ status: 'paired' }, 200, {}, [
        cookie(DISPLAY_COOKIE, sessionToken, SESSION_IDLE_SECONDS),
      ]);
    }

    let isAdmin = false;
    try {
      isAdmin = await verifyAdmin(request);
    } catch {
      return databaseError();
    }
    if (!isAdmin) return errorResponse(401, 'admin_access_denied');

    // Only verified owners consume D1 budgets; revocation has its own counter.
    const ownerKey = route === '/api/admin/revoke' ? 'admin-owner-revoke' : 'admin-owner';
    if (!await takeRateLimit(db, ownerKey, now, RATE_MINUTE_SECONDS, 30)) {
      return errorResponse(429, 'rate_limited', { 'Retry-After': String(RATE_MINUTE_SECONDS) });
    }
    if (route !== '/api/admin/displays') await admittedCleanup(db, now);

    if (route === '/api/admin/displays') {
      if (!listing) return errorResponse(400, 'invalid_request');
      const { scope, cursor } = listing;
      const result = await db.prepare(`SELECT d.id AS id, d.display_name AS name, d.created_at AS createdAt,
        d.expires_at AS expiresAt, d.revoked_at AS revokedAt,
        s.expires_at AS sessionExpiresAt, e.status AS enrollmentStatus,
        d.device_type AS deviceType, d.browser_label AS browserLabel, d.os_label AS osLabel,
        d.last_seen_at AS lastSeenAt, d.weather_location AS weatherLocation,
        d.weather_time_zone AS weatherTimeZone, d.weather_location_at AS weatherLocationAt
        FROM access_displays d
        JOIN access_enrollments e ON e.id = d.enrollment_id
        LEFT JOIN access_display_sessions s ON s.display_id = d.id
        WHERE ${scope === 'active' ? '' : 'NOT'} (d.revoked_at IS NULL AND d.expires_at > ?
          AND s.display_id IS NOT NULL AND s.expires_at > ? AND e.status = 'consumed')
        ${cursor ? 'AND (d.created_at < ? OR (d.created_at = ? AND d.id < ?))' : ''}
        ORDER BY d.created_at DESC, d.id DESC LIMIT ?`)
        .bind(now, now, ...(cursor ? [cursor.at, cursor.at, cursor.id] : []), LIST_PAGE_SIZE + 1).all<DisplayRow>();
      const rows = result.results.slice(0, LIST_PAGE_SIZE);
      const last = rows[rows.length - 1];
      const nextCursor = result.results.length > LIST_PAGE_SIZE && last
        ? `v1:${scope}:${last.createdAt}:${last.id}` : null;
      return json({ scope, nextCursor, displays: rows.map((row) => ({
        id: row.id,
        name: row.name,
        createdAt: row.createdAt,
        expiresAt: row.sessionExpiresAt === null ? row.expiresAt : Math.min(row.expiresAt, row.sessionExpiresAt),
        revoked: row.revokedAt !== null,
        revokedAt: row.revokedAt,
        expired: row.expiresAt <= now || (row.sessionExpiresAt !== null && row.sessionExpiresAt <= now),
        inactive: row.sessionExpiresAt === null || row.enrollmentStatus !== 'consumed',
        device: { type: row.deviceType, browser: row.browserLabel, os: row.osLabel },
        lastSeenAt: row.lastSeenAt,
        weatherArea: row.weatherLocation ? { label: row.weatherLocation, timeZone: row.weatherTimeZone, updatedAt: row.weatherLocationAt } : null,
      })) });
    }

    if (route.startsWith('/api/admin/photos/')) {
      const response = await additionalAdminHandler?.(request, route, now);
      return response || errorResponse(404, 'not_found');
    }
    if (route === '/api/admin/photos') {
      const response = await additionalAdminHandler?.(request, route, now);
      return response || errorResponse(404, 'not_found');
    }
    if (route === '/api/admin/label') {
      const body = await readDisplayNameBody(request);
      if (!body) return errorResponse(400, 'invalid_request');
      const updated = await db.prepare(`UPDATE access_displays SET display_name = ?
        WHERE id = ? AND revoked_at IS NULL AND expires_at > ? RETURNING id`)
        .bind(body.name, body.id, now).first<{ id: string }>();
      if (!updated) return errorResponse(404, 'display_not_found');
      return json({ status: 'updated', name: body.name });
    }

    if (route === '/api/admin/pairing') {
      if (!await takeRateLimit(db, 'admin-pairing', now, RATE_MINUTE_SECONDS, 10)) {
        return errorResponse(429, 'rate_limited', { 'Retry-After': String(RATE_MINUTE_SECONDS) });
      }
      // Only the newest owner-issued code stays live, limiting the window for a
      // copied code. The code itself is never stored in plaintext.
      let code = '';
      let codeHash = '';
      for (let attempt = 0; attempt < 5; attempt += 1) {
        code = pairingCode();
        codeHash = await hash(`pairing:${code}`);
        const existing = await db.prepare('SELECT id FROM access_enrollments WHERE code_hash = ? LIMIT 1')
          .bind(codeHash).first<{ id: string }>();
        if (!existing) break;
        code = '';
      }
      if (!code) return databaseError();
      const pairingId = crypto.randomUUID();
      const displayId = crypto.randomUUID();
      const expiresAt = now + PAIRING_SECONDS;
      await db.batch([
        db.prepare(`UPDATE access_enrollments SET expires_at = ?
          WHERE status = 'pending' AND pending_hash IS NULL AND expires_at > ?`).bind(now, now),
        db.prepare(`INSERT INTO access_enrollments
          (id, display_id, pending_hash, code_hash, created_at, expires_at, status)
          VALUES (?, ?, NULL, ?, ?, ?, 'pending')`)
          .bind(pairingId, displayId, codeHash, now, expiresAt),
      ]);
      return json({ code, expiresAt }, 201);
    }

    const body = await readSingleStringBody(request);
    if (!body) return errorResponse(400, 'invalid_request');

    const id = body.id;
    if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      return errorResponse(400, 'invalid_request');
    }
    const update = await db.prepare(`UPDATE access_displays SET revoked_at = ?
      WHERE id = ? AND revoked_at IS NULL RETURNING id`).bind(now, id).all<{ id: string }>();
    if (update.results.length === 0) {
      const exists = await db.prepare('SELECT id FROM access_displays WHERE id = ? LIMIT 1').bind(id).first<{ id: string }>();
      if (!exists) return errorResponse(404, 'display_not_found');
    }
    return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return databaseError();
  }
}

export async function readDisplaySession(
  request: Request,
  db: D1Database,
): Promise<{ id: string; expiresAt: number } | null> {
  const url = new URL(request.url);
  if (url.protocol !== 'https:' || url.search || url.hash) return null;
  const token = readCookie(request, DISPLAY_COOKIE);
  if (!token) return null;
  const now = nowSeconds();
  const tokenHash = await hash(`session:${token}`);
  const row = await db.prepare(`SELECT s.display_id AS id, s.expires_at AS expiresAt
    FROM access_display_sessions s JOIN access_displays d ON d.id = s.display_id
    JOIN access_enrollments e ON e.display_id = d.id
    WHERE s.token_hash = ? AND s.expires_at > ? AND d.expires_at > ?
      AND d.revoked_at IS NULL AND e.status = 'consumed' LIMIT 1`)
    .bind(tokenHash, now, now).first<{ id: string; expiresAt: number }>();
  return row && Number.isSafeInteger(row.expiresAt) && row.expiresAt > now
    ? { id: row.id, expiresAt: row.expiresAt }
    : null;
}

/** Resolve a valid display cookie to its server-side display scope; storage errors deny access. */
export async function getDisplaySession(
  request: Request,
  db: D1Database,
): Promise<{ id: string; expiresAt: number } | null> {
  try {
    return await readDisplaySession(request, db);
  } catch {
    return null;
  }
}

/**
 * Slide an active display session forward and return a replacement Set-Cookie value.
 * Renewal is limited to once per SESSION_RENEW_SECONDS so normal polling does not
 * become a D1 write on every request. Invalid, revoked or expired sessions never renew.
 */
export async function refreshDisplaySession(
  request: Request,
  db: D1Database,
  session: { id: string; expiresAt: number },
): Promise<string | null> {
  try {
    const url = new URL(request.url);
    if (url.protocol !== 'https:' || url.search || url.hash) return null;
    if (!/^[0-9a-f-]{36}$/i.test(session.id)) return null;
    if (!Number.isSafeInteger(session.expiresAt)) return null;
    const token = readCookie(request, DISPLAY_COOKIE);
    if (!token) return null;
    const now = nowSeconds();
    if (session.expiresAt <= now) return null;
    // Freshly renewed sessions skip the write; this caps renewal at once per day.
    if (session.expiresAt - now > SESSION_IDLE_SECONDS - SESSION_RENEW_SECONDS) return null;

    const expiresAt = now + SESSION_IDLE_SECONDS;
    const tokenHash = await hash(`session:${token}`);
    const batch = await db.batch([
      db.prepare(`UPDATE access_displays SET expires_at = MAX(expires_at, ?)
        WHERE id = ? AND revoked_at IS NULL AND expires_at > ?
          AND EXISTS (SELECT 1 FROM access_display_sessions s JOIN access_enrollments e ON e.display_id = s.display_id
            WHERE s.display_id = ? AND s.token_hash = ? AND s.expires_at = ? AND e.status = 'consumed')
        RETURNING id`)
        .bind(expiresAt, session.id, now, session.id, tokenHash, session.expiresAt),
      db.prepare(`UPDATE access_display_sessions SET expires_at = ?
        WHERE display_id = ? AND token_hash = ? AND expires_at = ?
          AND EXISTS (SELECT 1 FROM access_displays d
            WHERE d.id = ? AND d.revoked_at IS NULL AND d.expires_at > ?
            AND EXISTS (SELECT 1 FROM access_enrollments e WHERE e.display_id = d.id AND e.status = 'consumed'))
        RETURNING token_hash`)
        .bind(expiresAt, session.id, tokenHash, session.expiresAt, session.id, now),
    ]);
    if (batch[0]?.results?.length !== 1 || batch[1]?.results?.length !== 1) return null;
    return cookie(DISPLAY_COOKIE, token, SESSION_IDLE_SECONDS);
  } catch {
    return null;
  }
}

/** Consume the per-display weather budget. Pass only an id returned by getDisplaySession. */
export async function limitDisplayWeather(
  request: Request,
  db: D1Database,
  sessionId: string,
): Promise<boolean> {
  try {
    const url = new URL(request.url);
    if (url.protocol !== 'https:' || !/^[0-9a-f-]{36}$/i.test(sessionId)) return false;
    const now = nowSeconds();
    const sessionHash = await hash(`weather-session:${sessionId}`);
    return await takeRateLimit(db, `weather:${sessionHash}`, now, RATE_MINUTE_SECONDS, 6);
  } catch {
    return false;
  }
}

/**
 * Bound authenticated bootstrap polling so one stolen display cookie cannot drive
 * unbounded D1 reads. Normal clients poll once a minute; reloads fit comfortably.
 */
export async function limitDisplayBootstrap(
  request: Request,
  db: D1Database,
  sessionId: string,
): Promise<boolean> {
  const url = new URL(request.url);
  if (url.protocol !== 'https:' || !/^[0-9a-f-]{36}$/i.test(sessionId)) return false;
  const now = nowSeconds();
  const sessionHash = await hash(`bootstrap-session:${sessionId}`);
  return takeRateLimit(db, `bootstrap:${sessionHash}`, now, RATE_MINUTE_SECONDS, 12);
}

/** Bound private photo-list and object reads per active display session. */
export async function limitDisplayPhotos(
  request: Request,
  db: D1Database,
  sessionId: string,
): Promise<boolean> {
  try {
    const url = new URL(request.url);
    if (url.protocol !== 'https:' || !/^[0-9a-f-]{36}$/i.test(sessionId)) return false;
    const now = nowSeconds();
    const sessionHash = await hash(`photos-session:${sessionId}`);
    return await takeRateLimit(db, `photos:${sessionHash}`, now, RATE_MINUTE_SECONDS, 120);
  } catch {
    return false;
  }
}

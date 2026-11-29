import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { extname, join } from 'node:path';

const host = '127.0.0.1';
const port = Number(process.env.SABIO_ADMIN_FIXTURE_PORT || 8799);
const root = fileURLToPath(new URL('../dist/', import.meta.url));
const now = Math.floor(Date.now() / 1000);
const displays = [
  {
    id: 'fixture-living-room', name: 'Living room frame', createdAt: now - 86400 * 14,
    expiresAt: now + 86400 * 30, revoked: false, revokedAt: null, lastSeenAt: now - 90,
    device: { type: 'tablet', browser: 'Firefox 68.11.0', os: 'Android 4.4.2' },
    weatherArea: { city: 'Demo City', region: 'NY', timeZone: 'America/New_York', updatedAt: now - 600 },
  },
  {
    id: 'fixture-revoked', name: 'Retired test browser', createdAt: now - 86400 * 60,
    expiresAt: now + 86400 * 5, revoked: true, revokedAt: now - 86400 * 2, lastSeenAt: now - 86400 * 3,
    device: { type: 'desktop', browser: 'Firefox 128.0', os: 'Linux' }, weatherArea: null,
  },
];
displays.push({ ...displays[0], id: 'fixture-kitchen', name: 'Kitchen frame' });
let activeImport = null;
let googleConnected = true;
let photos = [];
let copied = 0;

const staticFiles = new Map([
  ['/admin', 'admin-shell'],
  ['/admin/', 'admin-shell'],
  ['/styles.css', 'styles.css'],
  ['/favicon.svg', 'favicon.svg'],
]);
const contentTypes = new Map([
  ['', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
]);

function json(response, status, value) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Sabio-Fixture': 'synthetic-loopback-only',
  });
  response.end(value === null ? '' : JSON.stringify(value));
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 4096) throw new Error('body_too_large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

const server = createServer(async (request, response) => {
  try {
    if (request.headers.host !== `${host}:${port}` ||
        (request.headers.origin && request.headers.origin !== `http://${host}:${port}`)) {
      json(response, 403, { error: 'origin_not_allowed' });
      return;
    }
    const url = new URL(request.url || '/', `http://${host}:${port}`);
    const staticName = request.method === 'GET'
      ? staticFiles.get(url.pathname) ?? (/^\/admin\/assets\/[A-Za-z0-9_-]+-[A-Za-z0-9_-]{8,64}\.js$/.test(url.pathname)
        ? url.pathname.slice(1) : null)
      : null;
    if (staticName) {
      const body = await readFile(join(root, staticName)).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
      if (!body) {
        json(response, 404, { error: 'not_found' });
        return;
      }
      response.writeHead(200, {
        'Content-Type': contentTypes.get(extname(staticName)) || 'application/octet-stream',
        'Cache-Control': 'no-store',
        'X-Sabio-Fixture': 'synthetic-loopback-only',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' https:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'",
      });
      response.end(body);
      return;
    }
    if (request.method === 'GET' && url.pathname === '/api/admin/displays') {
      const scope = url.searchParams.get('scope') || 'active';
      const cursor = url.searchParams.get('cursor');
      if (cursor !== null && !/^fixture-[1-9]\d*$/.test(cursor)) {
        json(response, 400, { error: 'invalid_cursor' });
        return;
      }
      const page = cursor ? Number(cursor.slice('fixture-'.length)) : 0;
      const matches = displays.filter((display) => display.revoked === (scope === 'history'));
      json(response, 200, { scope, displays: matches.slice(page, page + 1), nextCursor: matches.length > page + 1 ? `fixture-${page + 1}` : null });
      return;
    }
    if (request.method === 'GET' && url.pathname === '/api/admin/photos') {
      json(response, 200, { photos, activeImport, googleConnected });
      return;
    }
    if (request.method !== 'POST') {
      json(response, 404, { error: 'not_found' });
      return;
    }
    if (request.headers['content-type'] !== 'application/json') {
      json(response, 415, { error: 'invalid_content_type' });
      return;
    }
    const body = await readJson(request);
    if (url.pathname === '/api/admin/pairing') {
      json(response, 201, { code: 'TEST234567', expiresAt: Math.floor(Date.now() / 1000) + 600 });
    } else if (url.pathname === '/api/admin/label' && typeof body.id === 'string' && typeof body.name === 'string') {
      const display = displays.find((entry) => entry.id === body.id && !entry.revoked);
      if (display) display.name = body.name;
      json(response, display ? 200 : 404, display ? { status: 'updated' } : { error: 'not_found' });
    } else if (url.pathname === '/api/admin/revoke' && typeof body.id === 'string') {
      const display = displays.find((entry) => entry.id === body.id && !entry.revoked);
      if (display) { display.revoked = true; display.revokedAt = Math.floor(Date.now() / 1000); }
      json(response, display ? 204 : 404, display ? null : { error: 'not_found' });
    } else if (url.pathname === '/api/admin/photos/connect') {
      copied = 0;
      activeImport = {
        id: '123e4567-e89b-12d3-a456-426614174000',
        pickerUri: 'https://photos.google.com/picker?session=synthetic',
      };
      googleConnected = true;
      json(response, 200, { status: 'picker_ready' });
    } else if (url.pathname === '/api/admin/photos/import' && activeImport && activeImport.id === body.jobId) {
      if (photos.length >= 100) {
        json(response, 413, { error: 'photo_count_limit' });
        return;
      }
      photos.push({ id: randomUUID(), contentType: 'image/jpeg', sizeBytes: 64000, position: photos.length, createdAt: now });
      const done = ++copied === 3;
      if (done) activeImport = null;
      json(response, 200, { done, importedCount: copied });
    } else if (url.pathname === '/api/admin/photos/reorder' && Array.isArray(body.ids)) {
      const byId = new Map(photos.map((photo) => [photo.id, photo]));
      if (body.ids.length !== photos.length || new Set(body.ids).size !== photos.length ||
          body.ids.some((id) => !byId.has(id))) {
        json(response, 400, { error: 'invalid_order' });
        return;
      }
      photos = body.ids.map((id, position) => ({ ...byId.get(id), position }));
      json(response, 204, null);
    } else if (url.pathname === '/api/admin/photos/delete' && photos.some(({ id }) => id === body.photoId)) {
      photos = photos.filter(({ id }) => id !== body.photoId);
      json(response, 204, null);
    } else if (url.pathname === '/api/admin/photos/disconnect') {
      activeImport = null;
      googleConnected = false;
      json(response, 200, { disconnected: true, googleRevoked: true });
    } else if (url.pathname === '/api/admin/photos/cancel') {
      activeImport = null;
      json(response, 204, null);
    } else {
      json(response, 404, { error: 'not_found' });
    }
  } catch {
    json(response, 400, { error: 'invalid_request' });
  }
});

server.listen(port, host, () => {
  console.log(`Synthetic admin fixture: http://${host}:${port}/admin`);
});

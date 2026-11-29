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

const staticFiles = new Map([
  ['/admin', 'admin.html'],
  ['/admin.js', 'admin.js'],
  ['/styles.css', 'styles.css'],
  ['/favicon.svg', 'favicon.svg'],
]);
const contentTypes = new Map([
  ['.html', 'text/html; charset=utf-8'],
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
    const url = new URL(request.url || '/', `http://${host}:${port}`);
    const staticName = request.method === 'GET' ? staticFiles.get(url.pathname) : null;
    if (staticName) {
      const body = await readFile(join(root, staticName));
      response.writeHead(200, {
        'Content-Type': contentTypes.get(extname(staticName)) || 'application/octet-stream',
        'Cache-Control': 'no-store',
        'X-Sabio-Fixture': 'synthetic-loopback-only',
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
      json(response, 200, { photos: [], activeImport, googleConnected });
      return;
    }
    if (request.method !== 'POST') {
      json(response, 404, { error: 'not_found' });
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
      activeImport = {
        id: '123e4567-e89b-12d3-a456-426614174000',
        pickerUri: 'https://photos.google.com/picker?session=synthetic',
      };
      json(response, 200, { status: 'picker_ready' });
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

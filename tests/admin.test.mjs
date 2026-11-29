import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';

const dom = new JSDOM('<div id="root"></div>', { url: 'http://127.0.0.1/admin' });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
const { createRoot } = await import('react-dom/client');
const compiled = await build({
  entryPoints: ['web/admin-react.tsx'], bundle: true, jsx: 'automatic', platform: 'node',
  define: { 'process.env.NODE_ENV': '"test"' },
  external: ['react', 'react/jsx-runtime'], format: 'cjs', write: false,
});
const source = new vm.Script(compiled.outputFiles[0].text);
const require = createRequire(import.meta.url);
const fixtureId = '123e4567-e89b-12d3-a456-426614174000';
const picker = { id: fixtureId, pickerUri: 'https://photos.google.com/picker?session=synthetic' };
const display = (id, fields = {}) => ({ id, createdAt: 1792670000, expiresAt: 1795262000, revoked: false, ...fields });
const page = (displays = [], scope = 'active', nextCursor = null) => Response.json({ displays, scope, nextCursor });
const library = (fields = {}) => Response.json({ photos: [], activeImport: null, googleConnected: false, ...fields });
const pairing = () => Response.json({ code: 'ABCDEFGHJK', expiresAt: Date.now() / 1000 + 600 }, { status: 201 });
const flush = (action = () => {}) => act(async () => {
  action();
  await new Promise((resolve) => setTimeout(resolve, 0));
});

async function start(t, handler) {
  const calls = [];
  const timers = new Map();
  const navigations = [];
  let nextTimer = 0;
  const module = { exports: {} };
  source.runInNewContext({
    module, require, AbortController, URL, URLSearchParams, setTimeout, clearTimeout,
    window: {
      location: { search: '', assign: (url) => navigations.push(url) },
      setTimeout: (callback, delay) => (timers.set(++nextTimer, { callback, delay }), nextTimer),
      clearTimeout: (id) => timers.delete(id),
    },
    fetch(path, options) {
      calls.push({ path, options });
      return handler(path, options) ?? (path === '/api/admin/photos' ? library() :
        path === '/api/admin/displays?scope=history' ? page([], 'history') :
        path === '/api/admin/displays' ? page() : Response.json({}, { status: 404 }));
    },
  });
  const root = createRoot(document.querySelector('#root'));
  t.after(() => act(() => root.unmount()));
  await act(() => root.render(createElement(module.exports.default)));
  await flush();
  const node = (selector) => document.querySelector(selector);
  return {
    calls, navigations, timers, node,
    text: (selector) => node(selector).textContent,
    click: (selector) => flush(() => node(selector).click()),
    submit: (selector) => flush(() => node(selector).dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))),
  };
}

test('active sessions remain usable while independently loaded history fails', async (t) => {
  const history = Promise.withResolvers();
  const app = await start(t, (path) => {
    if (path === '/api/admin/displays') return page([display('usable-active')]);
    if (path.endsWith('scope=history')) return history.promise;
  });
  assert.match(app.text('#admin-displays'), /usable-active/, `${app.text('#admin-status')}; ${app.calls.map(({ path }) => path)}`);
  await flush(() => history.resolve(Response.json({}, { status: 503 })));
  assert.match(app.text('#admin-displays'), /usable-active/);
  assert.match(app.text('#admin-status'), /Cannot load session history/);
});

test('history paging does not cancel active paging; refresh aborts and supersedes a stale page', async (t) => {
  const active = Promise.withResolvers();
  let refreshed = false;
  const app = await start(t, (path) => {
    if (path === '/api/admin/displays') return refreshed ? page([display('fresh')]) : page([display('initial')], 'active', 'a');
    if (path.endsWith('scope=history')) return page([display('expired')], 'history', 'h');
    if (path.endsWith('cursor=a')) return active.promise;
    if (path.endsWith('cursor=h')) return page([display('revoked', { revoked: true })], 'history');
  });
  assert.equal(app.node('#revoked-history').open, false);
  assert.match(app.text('#revoked-displays'), /Expired/);
  assert.equal(app.node('#revoked-displays form, #revoked-displays button'), null);
  await app.click('#active-next');
  await app.click('#history-next');
  const signal = app.calls.find(({ path }) => path.endsWith('cursor=a')).options.signal;
  assert.equal(signal.aborted, false);
  assert.match(app.text('#revoked-displays'), /revoked/);
  assert.equal(app.node('#revoked-displays li:nth-child(2)'), null);
  refreshed = true;
  await app.click('#admin-refresh');
  assert.equal(signal.aborted, true);
  await flush(() => active.resolve(page([display('stale')])));
  assert.match(app.text('#admin-displays'), /fresh/);
  assert.doesNotMatch(app.text('#admin-displays'), /stale/);
});

test('pairing code expires; a later owner denial clears the code and ignores an in-flight response', async (t) => {
  const pending = Promise.withResolvers();
  let hold = false;
  let denied = false;
  const app = await start(t, (path) => {
    if (path === '/api/admin/displays') return hold ? pending.promise : page([display('owner-only')]);
    if (path === '/api/admin/pairing') return pairing();
    if (path === '/api/admin/photos' && denied) return Response.json({}, { status: 403 });
  });
  await app.submit('#pairing-form');
  assert.equal(app.text('#pairing-code'), 'ABCDEFGHJK');
  const { options } = app.calls.find(({ path }) => path === '/api/admin/pairing');
  assert.equal(options.credentials, 'same-origin');
  assert.equal(options.redirect, 'manual');
  assert.equal(options.headers['Content-Type'], 'application/json');
  const expiry = [...app.timers.values()].find(({ delay }) => delay > 12000);
  await act(expiry.callback);
  assert.equal(app.text('#pairing-code'), '');
  assert.match(app.text('#admin-status'), /expired/);
  await app.submit('#pairing-form');
  hold = true;
  await app.click('#admin-refresh');
  denied = true;
  await app.click('#photos-refresh');
  await flush(() => pending.resolve(page([display('stale-owner-only')])));
  assert.equal(app.text('#pairing-code'), '');
  assert.doesNotMatch(app.text('#admin-displays'), /owner-only/);
  assert.equal(app.node('#pairing-generate').disabled, true);
  assert.equal(app.node('#photos-connect').disabled, true);
  assert.match(app.text('#admin-status'), /Owner access denied/);
  const before = app.calls.length;
  await app.submit('#pairing-form');
  assert.equal(app.calls.length, before);
});

test('a failed replacement request clears the prior pairing code and leaves the form usable', async (t) => {
  let fail = false;
  const app = await start(t, (path) => {
    if (path === '/api/admin/pairing') return fail ? Response.json({}, { status: 503 }) : pairing();
  });

  await app.submit('#pairing-form');
  assert.equal(app.text('#pairing-code'), 'ABCDEFGHJK');
  fail = true;
  await app.submit('#pairing-form');
  assert.equal(app.text('#pairing-code'), '');
  assert.match(app.text('#admin-status'), /Could not generate a pairing code/);
  assert.equal(app.node('#pairing-generate').disabled, false);
});

test('an Access redirect clears pairing and photo state instead of following the redirect', async (t) => {
  let redirect = false;
  const app = await start(t, (path) => {
    if (path === '/api/admin/photos') return redirect ? { type: 'opaqueredirect', status: 0 } :
      library({ activeImport: picker, googleConnected: true });
    if (path === '/api/admin/pairing') return pairing();
  });
  await app.submit('#pairing-form');
  assert.equal(app.node('#photos-import-panel').hidden, false);
  redirect = true;
  await app.click('#photos-refresh');
  assert.equal(app.text('#pairing-code'), '');
  assert.equal(app.node('#photos-import-panel').hidden, true);
  assert.equal(app.node('#photos-connect').disabled, true);
  assert.match(app.text('#photos-status'), /Owner access denied/);
});

test('existing Google connection can import all 25 selected photos after a bounded rate-limit retry', async (t) => {
  let connected = true;
  let activeImport = null;
  let imported = 0;
  let requests = 0;
  const app = await start(t, (path) => {
    if (path === '/api/admin/photos') return library({ activeImport, googleConnected: connected });
    if (path.endsWith('/connect')) {
      activeImport = picker;
      return Response.json({ status: 'picker_ready' });
    }
    if (path.endsWith('/import')) {
      if (++requests === 14) return Response.json({ error: 'rate_limited' }, { status: 429, headers: { 'Retry-After': '60' } });
      if (++imported === 25) activeImport = null;
      return Response.json({ done: imported === 25 });
    }
    if (path.endsWith('/disconnect')) {
      connected = false;
      return Response.json({ disconnected: true, googleRevoked: true });
    }
  });
  await app.click('#photos-connect');
  assert.deepEqual(app.navigations, []);
  assert.equal(app.node('#photos-picker-link').href, picker.pickerUri);
  assert.equal(app.node('#photos-picker-link').rel, 'noopener noreferrer');
  await app.click('#photos-import');
  assert.equal(imported, 13);
  assert.equal(app.node('#photos-import').disabled, true);
  assert.match(app.text('#photos-status'), /continue automatically/);
  await act([...app.timers.values()].find(({ delay }) => delay === 60000).callback);
  assert.equal(imported, 25);
  assert.equal(requests, 26);
  assert.equal(app.node('#photos-import-panel').hidden, true);
  assert.equal(app.node('#photos-connect').disabled, false);
  await app.click('#photos-disconnect');
  assert.equal(app.node('#photos-disconnect').hidden, true);
});

test('Google OAuth navigation accepts the expected URL and rejects a different origin', async (t) => {
  let authorizationUrl = 'https://accounts.google.com.example.org/o/oauth2/v2/auth';
  const app = await start(t, (path) => {
    if (path.endsWith('/connect')) return Response.json({ authorizationUrl });
  });
  await app.click('#photos-connect');
  assert.deepEqual(app.navigations, []);
  authorizationUrl = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=synthetic';
  await app.click('#photos-connect');
  assert.deepEqual(app.navigations, [authorizationUrl]);
});

test('rename and revoke submit the intended display and refresh the active and history views', async (t) => {
  let current = display('frame', { name: 'Living room' });
  const app = await start(t, (path, options) => {
    if (path === '/api/admin/displays') return page(current.revoked ? [] : [current]);
    if (path.endsWith('scope=history')) return page(current.revoked ? [current] : [], 'history');
    if (path.endsWith('/label')) {
      const { id, name } = JSON.parse(options.body);
      assert.equal(id, 'frame');
      current = { ...current, name };
      return Response.json({ status: 'updated' });
    }
    if (path.endsWith('/revoke')) {
      assert.deepEqual(JSON.parse(options.body), { id: 'frame' });
      current = { ...current, revoked: true, revokedAt: 1792670010 };
      return new Response(null, { status: 204 });
    }
  });
  const input = app.node('#admin-displays input');
  await act(() => {
    const setValue = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setValue.call(input, 'Kitchen');
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
  await app.submit('#admin-displays form');
  assert.match(app.text('#admin-displays'), /Kitchen/);
  await app.click('#admin-displays li > button');
  assert.equal(app.node('#admin-displays form'), null);
  assert.match(app.text('#revoked-displays'), /Kitchen/);
});

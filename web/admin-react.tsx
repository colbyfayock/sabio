import { useEffect, useRef, useState } from 'react';
import { displayDetails } from './display-details';
import { createSessionQueries } from './admin-session-queries';
import { photoError } from './admin-react-errors';
import { MAX_IMPORT_PHOTOS } from '../shared/photo-limits';

type Scope = 'active' | 'history';
type Display = Record<string, unknown> & { id: string; createdAt: number; expiresAt: number; revoked: boolean };
type Photo = { id: string; contentType: string; sizeBytes: number; position: number; createdAt: number };
type Page = { rows: Display[]; cursor: string | null; loading: boolean };
type Library = { photos: Photo[]; connected: boolean; active: { id: string; url: string } | null };
const emptyPage = (): Page => ({ rows: [], cursor: null, loading: false });
const emptyLibrary = (): Library => ({ photos: [], connected: false, active: null });
const deniedMessage = 'Owner access denied. Sign in again and reload this page.';
const uuid = /^[0-9a-f-]{36}$/i;
function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function validateDisplays(rows: unknown[]): Display[] {
  return rows.map((v) => {
    if (!object(v) || typeof v.id !== 'string' || v.id.length > 128 || typeof v.createdAt !== 'number' || !Number.isFinite(v.createdAt) || typeof v.expiresAt !== 'number' || !Number.isFinite(v.expiresAt) || typeof v.revoked !== 'boolean') throw new Error('invalid_response');
    return v as Display;
  });
}
function validateLibrary(value: unknown): Library {
  if (!object(value) || !Array.isArray(value.photos) || value.photos.length > 100 || typeof value.googleConnected !== 'boolean') throw new Error('invalid_response');
  const photos = value.photos.map((p: unknown): Photo => {
    if (!object(p) || typeof p.id !== 'string' || !uuid.test(p.id) || typeof p.contentType !== 'string' || !['image/jpeg', 'image/png', 'image/webp'].includes(p.contentType) || typeof p.sizeBytes !== 'number' || !Number.isSafeInteger(p.sizeBytes) || p.sizeBytes <= 0 || typeof p.position !== 'number' || !Number.isInteger(p.position) || typeof p.createdAt !== 'number' || !Number.isFinite(p.createdAt)) throw new Error('invalid_photo');
    return p as Photo;
  });
  let active: Library['active'] = null;
  if (value.activeImport != null) {
    const v = value.activeImport;
    if (!object(v) || typeof v.id !== 'string' || !uuid.test(v.id) || typeof v.pickerUri !== 'string') throw new Error('invalid_response');
    const url = new URL(v.pickerUri);
    if (url.origin !== 'https://photos.google.com' || url.username || url.password) throw new Error('invalid_picker_url');
    active = { id: v.id, url: url.href };
  }
  return { photos, connected: value.googleConnected, active };
}
class RequestError extends Error {
  constructor(code: string, readonly retryAfter: number | null = null) { super(code); }
}

export default function AdminApp() {
  const [pages, setPages] = useState<Record<Scope, Page>>({ active: emptyPage(), history: emptyPage() });
  const [library, setLibrary] = useState<Library>(emptyLibrary);
  const [status, setStatus] = useState('');
  const [photoStatus, setPhotoStatus] = useState('');
  const [code, setCode] = useState('');
  const [denied, setDenied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [reauthorize, setReauthorize] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const state = useRef({ denied: false, alive: false, generation: 0, active: 0, history: 0, photoRead: 0, busy: false, photoBusy: false, timer: 0, controllers: new Set<AbortController>(), callback: '' });
  const queries = useRef<ReturnType<typeof createSessionQueries> | null>(null);

  function deny() {
    const s = state.current;
    if (s.denied) return;
    s.denied = true; s.generation++; s.active++; s.history++; s.photoRead++;
    for (const controller of s.controllers) controller.abort();
    queries.current?.clear();
    window.clearTimeout(s.timer);
    setCode(''); setPages({ active: emptyPage(), history: emptyPage() }); setLibrary(emptyLibrary());
    setDenied(true); setStatus(deniedMessage); setPhotoStatus(deniedMessage);
  }
  async function api(path: string, body?: object, timeoutMs = 12000, signal?: AbortSignal): Promise<unknown> {
    const s = state.current;
    if (s.denied || !s.alive) throw new Error('owner_denied');
    const generation = s.generation;
    const controller = new AbortController(); s.controllers.add(controller);
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    const timer = window.setTimeout(abort, timeoutMs);
    try {
      if (signal?.aborted) throw new Error('request_cancelled');
      const response = await fetch(path, { method: body ? 'POST' : 'GET', credentials: 'same-origin', redirect: 'manual', cache: 'no-store', headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: controller.signal });
      if (controller.signal.aborted) throw new Error('request_cancelled');
      if (response.status === 401 || response.status === 403 || response.type === 'opaqueredirect') deny();
      if (generation !== s.generation || !s.alive) throw new Error('owner_denied');
      if (!response.ok) {
        let error = 'admin_request_failed';
        try { const value: unknown = await response.json(); if (object(value) && typeof value.error === 'string') error = value.error; } catch { /* generic error */ }
        throw new RequestError(error, response.status === 429 && error === 'rate_limited' ? Number(response.headers.get('Retry-After') || 60) : null);
      }
      const value: unknown = response.status === 204 ? null : await response.json();
      if (controller.signal.aborted || generation !== s.generation || !s.alive) throw new Error('request_cancelled');
      return value;
    } finally { signal?.removeEventListener('abort', abort); window.clearTimeout(timer); s.controllers.delete(controller); }
  }
  async function refresh(scope?: Scope, cursor?: string | null) {
    const s = state.current;
    if (s.denied || !queries.current) return;
    const active = scope === 'history' ? null : ++s.active;
    const history = scope === 'active' ? null : ++s.history;
    queries.current.cancel(scope);
    setPages((p) => ({ active: active === null ? p.active : { ...p.active, loading: true }, history: history === null ? p.history : { ...p.history, loading: true } }));
    try {
      const target = scope || 'active';
      const path = scope ? `/api/admin/displays?scope=${scope}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}` : '/api/admin/displays';
      const result = await queries.current.read(path, target);
      const rows = validateDisplays(result.displays);
      if (s.denied || !s.alive) return;
      if (scope) {
        if (s[scope] !== (scope === 'active' ? active : history)) return;
        setPages((p) => ({ ...p, [scope]: { rows, cursor: result.nextCursor, loading: false } }));
      } else {
        if (s.active === active) setPages((p) => ({ ...p, active: { rows: rows.filter((r) => !r.revoked), cursor: result.nextCursor, loading: false } }));
        if (s.history === history) {
          if (result.modern) void refresh('history');
          else setPages((p) => ({ ...p, history: { rows: rows.filter((r) => r.revoked), cursor: null, loading: false } }));
        }
      }
    } catch {
      if (!s.denied && s.alive && ((active !== null && s.active === active) || (history !== null && s.history === history))) setStatus(scope === 'history' ? 'Cannot load session history. Refresh sessions to try again.' : 'Cannot load sessions. Check owner authentication and service configuration, then refresh.');
    } finally {
      if (s.alive && !s.denied) setPages((p) => ({ active: active !== null && s.active === active ? { ...p.active, loading: false } : p.active, history: history !== null && s.history === history ? { ...p.history, loading: false } : p.history }));
    }
  }
  async function refreshPhotos(load = () => api('/api/admin/photos')) {
    const s = state.current; const request = ++s.photoRead;
    try {
      const result = validateLibrary(await load());
      if (!s.alive || s.denied || request !== s.photoRead) return;
      setLibrary(result);
      const callback = s.callback;
      if (result.active) setPhotoStatus('A Google Photos selection is ready. Open the picker, select photos, then import them here.');
      else if (['picker-failed', 'google_photos_api_unavailable', 'google_photos_account_unavailable', 'picker_rate_limited', 'google_picker_response_invalid', 'google_picker_network_unavailable', 'picker_session_storage_failed', 'picker_session_unavailable'].includes(callback) || /^google_picker_http_\d{3}$/.test(callback)) setPhotoStatus(photoError(new Error(callback === 'picker-failed' ? 'picker_session_unavailable' : callback)));
      else if (callback === 'failed') setPhotoStatus('Google authorization returned, but Sabio could not finish setting up the connection. Check the OAuth client and try again.');
      else if (callback === 'expired') setPhotoStatus('That authorization attempt expired. Connect to Google Photos again.');
      else if (callback === 'cancelled') setPhotoStatus('Google Photos authorization was cancelled. Connect when you are ready to continue.');
      else setPhotoStatus(result.connected ? `${result.photos.length} private photo${result.photos.length === 1 ? '' : 's'} available. Google Photos is connected.` : result.photos.length ? `${result.photos.length} private photos available to the slideshow.` : 'The private library is empty.');
    } catch (e) { if (s.alive && !s.denied && request === s.photoRead) setPhotoStatus(photoError(e)); }
  }
  useEffect(() => {
    const s = state.current; s.alive = true; s.denied = false; s.callback = new URLSearchParams(window.location.search).get('photos') || '';
    queries.current = createSessionQueries((path, signal) => api(path, undefined, 12000, signal));
    void refresh(); void refreshPhotos();
    return () => { s.alive = false; s.generation++; s.active++; s.history++; s.photoRead++; window.clearTimeout(s.timer); for (const controller of s.controllers) controller.abort(); queries.current?.clear(); };
  }, []);
  async function mutate(path: string, body: object, success: string, failure: string) {
    const s = state.current; if (s.busy || s.denied) return;
    s.busy = true; setBusy(true);
    try { await api(path, body); if (!s.denied) { setStatus(success); await refresh(); } }
    catch { if (!s.denied && s.alive) setStatus(failure); }
    finally { s.busy = false; if (s.alive) setBusy(false); }
  }
  async function pair() {
    const s = state.current; if (s.busy || s.denied) return;
    const generation = s.generation;
    s.busy = true; setBusy(true); window.clearTimeout(s.timer); setCode('');
    try {
      const v = await api('/api/admin/pairing', {});
      if (s.denied || !s.alive || s.generation !== generation) return;
      if (!object(v) || typeof v.code !== 'string' || !/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{10}$/.test(v.code)) throw new Error('invalid_response');
      const expires = typeof v.expiresAt === 'number' && Number.isFinite(v.expiresAt) ? v.expiresAt : null;
      setCode(v.code); setStatus(`Enter this code on the display before ${expires === null ? 'ten minutes from now' : new Date(expires * 1000).toLocaleTimeString()}. It can be used once.`);
      s.timer = window.setTimeout(() => { setCode(''); setStatus('Pairing code expired. Generate a new code to pair a display.'); }, expires === null ? 600000 : Math.max(0, Math.min(600000, expires * 1000 - Date.now())));
    } catch { if (!s.denied && s.alive) setStatus('Could not generate a pairing code. Check owner authentication and service configuration, then retry.'); }
    finally { s.busy = false; if (s.alive) setBusy(false); }
  }
  async function photoAction(action: () => Promise<void>) {
    const s = state.current; if (s.photoBusy || s.denied) return;
    s.photoBusy = true; setPhotoBusy(true);
    try { await action(); } catch (e) { if (!s.denied && s.alive) { if (e instanceof Error && e.message === 'google_reconnect_required') setReauthorize(true); setPhotoStatus(photoError(e)); } }
    finally { s.photoBusy = false; if (s.alive) setPhotoBusy(false); }
  }
  async function connect() {
    setPhotoStatus(reauthorize ? 'Reconnecting to Google Photos…' : 'Opening Google Photos…');
    const v = await api('/api/admin/photos/connect', reauthorize ? { reauthorize: true } : {});
    if (state.current.denied || !state.current.alive) return;
    if (!object(v)) throw new Error('invalid_response');
    if (typeof v.authorizationUrl === 'string') {
      const url = new URL(v.authorizationUrl);
      if (url.origin !== 'https://accounts.google.com' || url.pathname !== '/o/oauth2/v2/auth' || url.username || url.password) throw new Error('invalid_authorization_url');
      window.location.assign(url.href); return;
    }
    if (v.status !== 'picker_ready') throw new Error('invalid_response');
    setReauthorize(false); await refreshPhotos();
  }
  async function disconnect() {
    setPhotoStatus('Disconnecting Google Photos… Imported photos will remain in Sabio.');
    const v = await api('/api/admin/photos/disconnect', {});
    if (!object(v) || v.disconnected !== true || typeof v.googleRevoked !== 'boolean') throw new Error('invalid_response');
    setReauthorize(false); await refreshPhotos();
    if (!state.current.denied) setPhotoStatus(v.googleRevoked ? 'Google Photos disconnected. Imported photos remain in Sabio until removed.' : 'Disconnected from Sabio, but Google could not confirm revocation. Revoke Sabio in your Google Account security settings; imported photos remain in Sabio.');
  }
  async function importPhotos() {
    if (!library.active) return;
    let retries = 2;
    const request = async (path: string, body?: object, timeout?: number): Promise<unknown> => {
      for (;;) { try { return await api(path, body, timeout); } catch (e) {
        const delay = e instanceof RequestError ? e.retryAfter : null;
        if (delay === null || !Number.isInteger(delay) || delay < 1 || delay > 60 || retries-- <= 0) throw e;
        setPhotoStatus('Sabio is limiting admin requests. The import will continue automatically.');
        await new Promise<void>((resolve) => { window.setTimeout(resolve, delay * 1000); });
        if (state.current.denied || !state.current.alive) throw new Error('owner_denied');
      } }
    };
    setPhotoStatus('Importing selected photos into private storage…');
    for (let step = 0; step < MAX_IMPORT_PHOTOS; step++) {
      const v = await request('/api/admin/photos/import', { jobId: library.active.id }, 30000);
      if (!object(v) || typeof v.done !== 'boolean') throw new Error('invalid_response');
      if (state.current.denied || !state.current.alive) return;
      if (v.done) {
        setLibrary((current) => ({ ...current, active: null }));
        await refreshPhotos(() => request('/api/admin/photos'));
        return;
      }
      setPhotoStatus('Importing selected photos…');
    }
    throw new Error('photo_import_failed');
  }
  async function cancelImport() {
    if (!library.active) return;
    await api('/api/admin/photos/cancel', { jobId: library.active.id });
    if (state.current.denied || !state.current.alive) return;
    setLibrary((current) => ({ ...current, active: null }));
    await refreshPhotos();
  }
  async function movePhoto(index: number, direction: -1 | 1) {
    const ids = library.photos.map(({ id }) => id);
    [ids[index], ids[index + direction]] = [ids[index + direction], ids[index]];
    await api('/api/admin/photos/reorder', { ids });
    await refreshPhotos();
  }
  async function removePhoto(photoId: string) {
    await api('/api/admin/photos/delete', { photoId });
    await refreshPhotos();
    if (!state.current.denied && state.current.alive) setPhotoStatus('Photo removed from private storage.');
  }
  const photoDisabled = denied || photoBusy;
  const connectLabel = library.active ? 'Picker session active' : !library.connected ? 'Connect Google Photos'
    : reauthorize ? 'Reconnect Google Photos' : 'Open Google Photos Picker';

  return <main className="admin-page">
    <header className="rail-head">
      <span className="brand">sabio</span><span className="folio">Owner administration</span>
    </header>
    <section className="dialog" aria-labelledby="pairing-title">
      <h1 id="pairing-title">Welcome a display.</h1>
      <p>Generate a one-time code here, then enter it on the display within ten minutes. Only generate a code while you are pairing a display you control. Treat the code as a password until it expires; generating a new code invalidates the previous one. A paired display stays active while it keeps checking in; seven days offline requires pairing again. Revoked displays must pair again. A copied browser credential can impersonate its display.</p>
      <form id="pairing-form" onSubmit={(e) => { e.preventDefault(); void pair(); }}>
        <button className="text-button" id="pairing-generate" type="submit" disabled={busy || denied}>Generate pairing code</button>
      </form>
      <p className="pairing-code" id="pairing-code" role="status" aria-label="Pairing code">{denied ? '' : code}</p>
      <p id="admin-status" role="status" aria-live="polite">{denied ? deniedMessage : status}</p>
    </section>
    <section aria-labelledby="displays-title">
      <h2 id="displays-title">Active browser sessions</h2>
      <p className="small-note">Names are owner labels, not device identity. Device/browser details are approximate and spoofable. Location is the last successful weather area, not physical or IP location; it remains after ZIP reset or failed lookup.</p>
      <p className="small-note">Each page shows up to 100 sessions. Next moves to older entries; Refresh starts again. Sessions may expire or be revoked while browsing.</p>
      <button className="text-button" id="admin-refresh" type="button" disabled={denied} onClick={() => void refresh()}>Refresh sessions</button>
      {!denied && !pages.active.loading && pages.active.rows.length === 0 && <p>No active browser sessions on this page. Refresh sessions to start again.</p>}
      <ul className="admin-list" id="admin-displays">
        {pages.active.rows.map((d) => <DisplayItem key={d.id} display={d} disabled={busy || denied} mutate={mutate} />)}
      </ul>
      <button className="text-button" id="active-next" type="button" hidden={!pages.active.cursor || denied} disabled={pages.active.loading || denied} onClick={() => void refresh('active', pages.active.cursor)}>Next active page</button>
      <details className="revoked-history" id="revoked-history" hidden={!pages.history.rows.length || denied} onToggle={(e) => setHistoryOpen(e.currentTarget.open)}>
        <summary id="revoked-summary">{historyOpen ? 'Hide' : 'Show'} expired or revoked sessions ({pages.history.rows.length})</summary>
        <ul className="admin-list revoked-list" id="revoked-displays">
          {pages.history.rows.map((d) => <DisplayItem key={d.id} display={d} history disabled mutate={mutate} />)}
        </ul>
        <button className="text-button" id="history-next" type="button" hidden={!pages.history.cursor || denied} disabled={pages.history.loading || denied} onClick={() => void refresh('history', pages.history.cursor)}>Next history page</button>
      </details>
    </section>
    <section className="photo-library" aria-labelledby="photos-title">
      <h2 id="photos-title">Private slideshow photos</h2>
      <p className="small-note">Connect Google Photos, search for an album, then select up to 25 still photos. Sabio copies the selected photos into private storage. Run another import to add more.</p>
      <p className="small-note">Imported photos are served only to authenticated Sabio displays. Cloudflare account administrators retain provider-level access. Imports stop at the configured storage limits; account-level usage can still incur charges, so live setup requires a separate billing review.</p>
      <button className="text-button" id="photos-connect" type="button" disabled={photoDisabled || !!library.active} onClick={() => void photoAction(connect)}>{connectLabel}</button>
      <button className="text-button" id="photos-disconnect" type="button" hidden={!library.connected} disabled={photoDisabled} onClick={() => void photoAction(disconnect)}>Disconnect Google Photos</button>
      <p className="small-note">Disconnect revokes Sabio’s Google authorization. Photos already imported into Sabio remain until removed below.</p>
      <div id="photos-import-panel" hidden={!library.active || denied}>
        {library.active && <p><a id="photos-picker-link" href={library.active.url} target="_blank" rel="noopener noreferrer">Open Google Photos Picker</a></p>}
        <p className="small-note">In Google Photos, search for the album and select the photos you want to import. Return here when you finish selecting.</p>
        <button className="text-button" id="photos-import" type="button" disabled={photoDisabled} onClick={() => void photoAction(importPhotos)}>Import selected photos</button>
        <button className="text-button" id="photos-cancel" type="button" disabled={photoDisabled} onClick={() => void photoAction(cancelImport)}>Cancel selection</button>
      </div>
      <p id="photos-status" className="small-note" role="status" aria-live="polite">{denied ? deniedMessage : photoStatus}</p>
      <button className="text-button" id="photos-refresh" type="button" disabled={denied} onClick={() => void refreshPhotos()}>Refresh photo library</button>
      {!denied && library.photos.length === 0 && <p>No imported photos. Built-in sample photos remain available on displays.</p>}
      <ul className="admin-list" id="photos-list">
        {library.photos.map((p, i) => <li key={p.id}>
          <h3>Photo {i + 1}</h3>
          <p className="small-note">{p.contentType} · {(p.sizeBytes / 1024 / 1024).toFixed(2)} MB · Added {new Date(p.createdAt * 1000).toLocaleDateString()}</p>
          <div className="photo-actions">
            <button type="button" className="text-button" disabled={photoDisabled || i === 0} onClick={() => void photoAction(() => movePhoto(i, -1))}>Move earlier</button>
            <button type="button" className="text-button" disabled={photoDisabled || i === library.photos.length - 1} onClick={() => void photoAction(() => movePhoto(i, 1))}>Move later</button>
            <button type="button" className="text-button" disabled={photoDisabled} onClick={() => void photoAction(() => removePhoto(p.id))}>Remove photo</button>
          </div>
        </li>)}
      </ul>
    </section>
    <p className="small-note">Owner authentication is performed by Cloudflare Access. No owner password or provider credential belongs on the frame.</p>
  </main>;
}

function DisplayItem({ display: d, history = false, disabled, mutate }: { display: Display; history?: boolean; disabled: boolean; mutate: (path: string, body: object, success: string, failure: string) => Promise<void> }) {
  const [name, setName] = useState(typeof d.name === 'string' && d.name.length <= 80 ? d.name : '');
  useEffect(() => { setName(typeof d.name === 'string' && d.name.length <= 80 ? d.name : ''); }, [d.name]);
  const details = displayDetails(d);
  const historyStatus = d.revoked
    ? `Revoked ${typeof d.revokedAt === 'number' && Number.isFinite(d.revokedAt) ? new Date(d.revokedAt * 1000).toLocaleString() : 'at an unknown time'}`
    : d.inactive === true ? 'Session unavailable; pairing is required again.' : 'Expired; pairing is required again.';
  return <li className={history ? 'revoked-item' : undefined}>
    <h3>{details.title}</h3>
    {[details.platform, details.seen, details.location].map((line, i) => <p className="small-note" key={i}>{line}</p>)}
    <p className="small-note">Browser ID: {d.id} · Added {new Date(d.createdAt * 1000).toLocaleString()}{history ? '' : ' · Renews while active'} · Expires {new Date(d.expiresAt * 1000).toLocaleString()}</p>
    {history ? <p className="revoked-status">{historyStatus}</p> : <>
      <form onSubmit={(e) => {
        e.preventDefault();
        void mutate('/api/admin/label', { id: d.id, name }, 'Display name saved.', 'Could not save display name. Use up to 80 characters and avoid markup/control characters.');
      }}>
        <label htmlFor={`display-name-${d.id}`}>Display name</label>
        <input id={`display-name-${d.id}`} type="text" maxLength={80} autoComplete="off" value={name} aria-label={`Display name for ${d.id}`} onChange={(e) => setName(e.currentTarget.value)} />
        <button className="text-button" type="submit" disabled={disabled}>Save name</button>
      </form>
      <button className="text-button" type="button" disabled={disabled} onClick={() => {
        void mutate('/api/admin/revoke', { id: d.id }, 'Browser revoked. Protected requests will be denied immediately; an online display checks its session at least once per minute.', 'Revocation failed. Check owner access and retry.');
      }}>Revoke browser</button>
    </>}
  </li>;
}

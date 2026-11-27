// The browser side against the real server handlers: two "browsers" (two IndexedDB states), one administrator.
import 'fake-indexeddb/auto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FileStore } from '../server/store-file.js';
import { ADMIN_EMAIL, readConfig, setContext } from '../server/config.js';
import { resetAuthMemory } from '../server/auth.js';
import * as login from '../server/handlers/login.js';
import * as logout from '../server/handlers/logout.js';
import * as session from '../server/handlers/session.js';
import * as stage from '../server/handlers/stage.js';
import * as publishH from '../server/handlers/publish.js';
import * as rollbackH from '../server/handlers/rollback.js';
import * as versionsH from '../server/handlers/versions.js';
import * as snapshotH from '../server/handlers/snapshot.js';
import * as datasetH from '../server/handlers/dataset.js';
import { getDb, loadAppData, listMeta, resetDbHandle, saveDataset } from '../src/lib/store/db';
import { adminLogin, resetBackendProbe } from '../src/lib/sync/api';
import { publishLocal, syncPublished } from '../src/lib/sync/published';
import { loadSync, localChanges, markClean } from '../src/lib/sync/state';
import type { AppData, DatasetMeta, DatasetPayload } from '../src/lib/types';
import { buildCtx, buildView } from '../src/lib/metrics/landing';
import { build } from './dealer-fixtures';

const ORIGIN = 'https://crm.example.test';
const ADMIN_SECRET = 'correct horse battery staple';
let dir: string;
let jar = '';
const routes: Record<string, (r: Request) => Promise<Response>> = {
  '/api/snapshot': snapshotH.GET, '/api/dataset': datasetH.GET, '/api/admin/session': session.GET, '/api/admin/versions': versionsH.GET,
  '/api/admin/stage': stagePost(), '/api/admin/publish': publishH.POST, '/api/admin/rollback': rollbackH.POST, '/api/admin/login': login.POST, '/api/admin/logout': logout.POST,
};
function stagePost() {
  return stage.POST;
}

/** fetch() that talks to the handlers directly, carrying the cookie jar of the "browser" */
function installFetch() {
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(typeof input === 'string' ? input : (input as Request).url ?? String(input), ORIGIN);
    const headers = new Headers(init.headers);
    headers.set('x-forwarded-for', '203.0.113.5');
    if (init.method && init.method !== 'GET') headers.set('origin', ORIGIN);
    if (jar && init.credentials !== 'omit') headers.set('cookie', jar);
    const handler = routes[url.pathname];
    if (!handler) return new Response('not found', { status: 404 });
    const res = await handler(new Request(url, { method: init.method ?? 'GET', headers, body: init.body as BodyInit | undefined }));
    const sc = res.headers.get('set-cookie');
    if (sc) jar = /Max-Age=0/.test(sc) ? '' : sc.split(';')[0];
    return res;
  }) as typeof fetch;
}

async function freshBrowser() {
  const db = await getDb();
  db.close();
  resetDbHandle();
  await new Promise<void>((res) => {
    const r = indexedDB.deleteDatabase('hero-crm-tracker');
    r.onsuccess = r.onerror = r.onblocked = () => res();
  });
  resetDbHandle();
  jar = '';
}


const meta = (source: string, scope: string, n: number, periodStart: string | null, periodEnd: string | null): DatasetMeta => ({
  id: `${source}:${scope}`, source: source as DatasetMeta['source'], scope, fileName: `${source}-${scope}.csv`, importedAt: '2026-11-02T00:00:00.000Z', periodStart, periodEnd, period: scope,
  rawCount: n, validCount: n, duplicateCount: 0, invalidCount: 0, flaggedCount: 0, mappingVersion: 'm1', columns: [], mapping: {}, inference: [], fileSize: 1, mode: 'add', extra: {},
});
/** the datasets a simulated administrator would publish for `common` dealers present in both systems */
function datasetsFor(common: number, opts: { appOnly?: number; dsOnly?: number } = {}): DatasetPayload[] {
  const d = build({ common, appOnly: opts.appOnly ?? 2, dsOnly: opts.dsOnly ?? 5 });
  const mk = (scope: string, month: string) => {
    const recs = d.dealerLines.filter((l) => l.month === month).map((l) => ({ ...l, datasetId: `dealer_orders:${scope}` }));
    return { meta: meta('dealer_orders', scope, recs.length, `${month}-01`, `${month}-28`), records: recs, issues: [], raw: [] } as DatasetPayload;
  };
  const ds = d.dsOrders.map((o) => ({ ...o, datasetId: 'ds_orders:all' }));
  return [mk('2026-10', '2026-10'), mk('2026-11', '2026-11'), { meta: meta('ds_orders', 'all', ds.length, '2026-10-01', '2026-11-30'), records: ds, issues: [], raw: [] } as DatasetPayload];
}
const common = async (): Promise<number> => {
  const data = (await loadAppData(1)) as AppData;
  const ctx = buildCtx(data);
  return ctx ? buildView(ctx, { range: null, dealers: [], channel: 'both', models: [] }).overlap.common : 0;
};
async function adminPublishes(ps: DatasetPayload[]) {
  await adminLogin(ADMIN_EMAIL, ADMIN_SECRET);
  for (const p of ps) await saveDataset(p);
  const ids = ps.map((p) => p.meta.id);
  await publishLocal({ ids, remove: [], baseVersion: null, note: 'test' });
  expect(await localChanges()).toEqual([]);
}

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-sync-'));
  setContext({ cfg: { ...readConfig({ CRM_ADMIN_SECRET: ADMIN_SECRET, CRM_SESSION_SECRET: 's'.repeat(40), CRM_PUBLISH_PEPPER: 'p'.repeat(40) }) }, store: new FileStore(dir), now: () => Date.now() });
  resetAuthMemory();
  resetBackendProbe();
  installFetch();
  await freshBrowser();
});
afterEach(() => {
  setContext(null);
  fs.rmSync(dir, { recursive: true, force: true });
});

describe.each([11, 22, 30])('published data with %i common dealers reaches a viewer', (n) => {
  it('is fetched from the published version and the common dealers are counted from it', async () => {
    await adminPublishes(datasetsFor(n));
    await freshBrowser(); // a viewer with nothing but the embedded baseline of an older, smaller dealer set
    for (const p of datasetsFor(11)) { await saveDataset(p); await markClean([p.meta]); }
    expect(await common()).toBe(11); // before the sync: the embedded baseline
    const r = await syncPublished();
    expect(r).toMatchObject({ state: 'updated', error: null });
    expect(r.versionId).toBeTruthy();
    expect(await common()).toBe(n); // after: what was published
    const sync = await loadSync();
    expect(Object.keys(sync.shas).sort()).toEqual(['dealer_orders:2026-10', 'dealer_orders:2026-11', 'ds_orders:all']); // all three are marked as coming from the published version
    expect(sync.versionId).toBe(r.versionId);
  });
});

describe('what the viewer is told when published data cannot be had', () => {
  it('the new Dealer App files are not in the published version unless they were published: the viewer keeps the old dealers and the source says so', async () => {
    // the administrator imported a 22-dealer Dealer App file but published only the DataSense orders
    const all = datasetsFor(22);
    await adminLogin(ADMIN_EMAIL, ADMIN_SECRET);
    await saveDataset(all[2]);
    await publishLocal({ ids: ['ds_orders:all'], remove: [], baseVersion: null, note: 'DataSense only' });
    await freshBrowser();
    for (const p of datasetsFor(11).slice(0, 2)) { await saveDataset(p); await markClean([p.meta]); }
    const r = await syncPublished();
    expect(r.state).toBe('updated');
    expect(Object.keys((await loadSync()).shas)).toEqual(['ds_orders:all']); // dealer_orders came from the embedded baseline, not from Blob
    expect(await common()).toBe(11);
  });
  it('an unreadable status answer is reported with its reason, and nothing stored changes', async () => {
    for (const p of datasetsFor(11)) { await saveDataset(p); await markClean([p.meta]); }
    const keep = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => (String(input).includes('/api/snapshot') ? new Response(JSON.stringify({ error: 'server_error' }), { status: 500, headers: { 'content-type': 'application/json' } }) : keep(input))) as typeof fetch;
    const r = await syncPublished();
    expect(r.state).toBe('offline');
    expect(r.error).toMatch(/answered 500/);
    expect(await common()).toBe(11);
    globalThis.fetch = (async () => { throw new TypeError('fetch failed'); }) as typeof fetch;
    const r2 = await syncPublished();
    expect(r2.error).toMatch(/could not be reached \(fetch failed\)/);
    globalThis.fetch = keep;
  });
  it('a host without any API is not an error (nothing to warn about), unlike a service that fails', async () => {
    const keep = globalThis.fetch;
    globalThis.fetch = (async () => new Response('not found', { status: 404 })) as typeof fetch;
    const r = await syncPublished();
    expect(r).toMatchObject({ state: 'offline', error: null });
    globalThis.fetch = keep;
  });
  it('a dataset that cannot be downloaded leaves the browser as it was, reports the failure, and the next try recovers', async () => {
    await adminPublishes(datasetsFor(22));
    await freshBrowser();
    for (const p of datasetsFor(11)) { await saveDataset(p); await markClean([p.meta]); }
    const keep = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => (String(input).includes('/api/dataset') ? new Response('boom', { status: 500 }) : keep(input, init))) as typeof fetch;
    const r = await syncPublished();
    expect(r.state).toBe('error');
    expect(r.error).toMatch(/could not be applied: .*500/);
    expect(await common()).toBe(11); // no half-applied data
    expect((await loadSync()).versionId).toBeNull(); // not recorded as applied: it will be tried again
    globalThis.fetch = keep;
    const again = await syncPublished();
    expect(again).toMatchObject({ state: 'updated', error: null });
    expect(await common()).toBe(22);
  });
  it('a download that does not match its checksum is refused and reported', async () => {
    await adminPublishes(datasetsFor(22));
    await freshBrowser();
    for (const p of datasetsFor(11)) { await saveDataset(p); await markClean([p.meta]); }
    const keep = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await keep(input, init);
      if (!String(input).includes('/api/dataset')) return res;
      const b = new Uint8Array(await res.arrayBuffer());
      b[b.length - 1] ^= 0xff;
      return new Response(b, { status: 200 });
    }) as typeof fetch;
    const r = await syncPublished();
    expect(r.state).toBe('error');
    expect(r.error).toMatch(/checksum/);
    expect(await common()).toBe(11);
    globalThis.fetch = keep;
  });
  it('a forced refresh downloads the published datasets again, but never overwrites an unpublished local import', async () => {
    await adminPublishes(datasetsFor(22));
    await freshBrowser();
    for (const p of datasetsFor(11)) { await saveDataset(p); await markClean([p.meta]); }
    await syncPublished();
    // a local, unpublished change to the November Dealer App file
    const local = datasetsFor(30)[1];
    local.meta.importedAt = '2026-11-03T00:00:00.000Z';
    local.meta.mode = 'replace';
    await saveDataset(local);
    const r = await syncPublished({ force: true });
    expect(r.keptLocal).toEqual(['dealer_orders:2026-11']);
    expect(r.error).toBeNull();
    expect((await listMeta()).find((m) => m.id === 'dealer_orders:2026-11')!.importedAt).toBe('2026-11-03T00:00:00.000Z');
  });
});

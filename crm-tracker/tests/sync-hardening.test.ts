// The pieces that make "published" mean "everybody gets it": confirmation against the public snapshot, and the embedded baseline never
// shadowing a published dataset.
import 'fake-indexeddb/auto';
import zlib from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DatasetMeta, DatasetPayload } from '../src/lib/types';

vi.mock('@snapshot', () => {
  const meta = { id: 'ds_orders:all', source: 'ds_orders', scope: 'all', fileName: 'embedded.xls', importedAt: '2026-10-29T00:00:00.000Z', periodStart: null, periodEnd: null, period: null, rawCount: 1, validCount: 1, duplicateCount: 0, invalidCount: 0, flaggedCount: 0, mappingVersion: 'm', columns: [], mapping: {}, inference: [], fileSize: 1, mode: 'add', extra: {} };
  const payloads = [{ meta, records: [{ key: 'EMBEDDED-1', orderNo: 'EMBEDDED-1' }], issues: [] }];
  return { SNAPSHOT: { info: { label: 'snapshot-new', builtAt: '2026-10-29T10:00:00.000Z', datasets: 1 }, b64: zlib.gzipSync(Buffer.from(JSON.stringify(payloads))).toString('base64') } };
});

import { getDb, kvSet, listMeta, loadPayload, resetDbHandle, saveDataset } from '../src/lib/store/db';
import { confirmPublished } from '../src/lib/sync/published';
import { loadSync, markClean, saveSync } from '../src/lib/sync/state';
import { seedIfFirstOpen } from '../src/lib/store/snapshot';

async function freshBrowser() {
  const db = await getDb();
  db.close();
  resetDbHandle();
  await new Promise<void>((res) => {
    const r = indexedDB.deleteDatabase('hero-crm-tracker');
    r.onsuccess = r.onerror = r.onblocked = () => res();
  });
  resetDbHandle();
}
const published = (id: string, shaTag: string): DatasetPayload => ({
  meta: { id, source: id.split(':')[0], scope: id.split(':')[1], fileName: 'published.xls', importedAt: '2026-11-02T00:00:00.000Z', periodStart: null, periodEnd: null, period: null, rawCount: 2, validCount: 2, duplicateCount: 0, invalidCount: 0, flaggedCount: 0, mappingVersion: 'm', columns: [], mapping: {}, inference: [], fileSize: 1, mode: 'add', extra: { shaTag } } as unknown as DatasetMeta,
  records: [{ key: 'PUB-1', orderNo: 'PUB-1' }, { key: 'PUB-2', orderNo: 'PUB-2' }], issues: [], raw: [],
});

describe('confirming a publish against the public snapshot', () => {
  const real = globalThis.fetch;
  afterEach(() => { globalThis.fetch = real; });
  const status = (versionId: string, ids: string[]) => new Response(JSON.stringify({ configured: true, publishedAt: '2026-11-02T00:00:00Z', version: { versionId, createdAt: 'x', action: 'publish', note: '', datasets: ids.map((id) => ({ id, sha256: 'a'.repeat(64) })) } }), { status: 200, headers: { 'content-type': 'application/json' } });

  it('succeeds once the snapshot names the new version and lists every dataset', async () => {
    globalThis.fetch = (async () => status('v2', ['a:1', 'b:1'])) as typeof fetch;
    const st = await confirmPublished('v2', ['a:1', 'b:1'], [], 2, 1);
    expect(st.version?.versionId).toBe('v2');
  });
  it('waits through a stale edge copy and then succeeds', async () => {
    let n = 0;
    globalThis.fetch = (async () => (++n < 3 ? status('v1', ['a:1']) : status('v2', ['a:1']))) as typeof fetch;
    await expect(confirmPublished('v2', ['a:1'], [], 5, 1)).resolves.toBeTruthy();
    expect(n).toBe(3);
  });
  it('asks for a fresh answer every time (a unique address, so no CDN copy can answer)', async () => {
    const urls: string[] = [];
    globalThis.fetch = (async (u: RequestInfo | URL) => { urls.push(String(u)); return status('v2', ['a:1']); }) as typeof fetch;
    await confirmPublished('v2', ['a:1'], [], 1, 1);
    expect(urls[0]).toMatch(/^\/api\/snapshot\?fresh=\d+$/);
  });
  it('fails, saying what it saw, when the snapshot never shows the version (so no "Published" is shown)', async () => {
    globalThis.fetch = (async () => status('v1', ['a:1'])) as typeof fetch;
    await expect(confirmPublished('v2', ['a:1'], [], 3, 1)).rejects.toThrow(/still shows version v1 instead of v2/);
  });
  it('fails when a dataset that was sent is missing from the snapshot, or one that was removed is still there', async () => {
    globalThis.fetch = (async () => status('v2', ['a:1'])) as typeof fetch;
    await expect(confirmPublished('v2', ['a:1', 'b:1'], [], 2, 1)).rejects.toThrow();
    await expect(confirmPublished('v2', ['a:1'], ['a:1'], 2, 1)).rejects.toThrow();
  });
  it('fails when the service does not answer at all', async () => {
    globalThis.fetch = (async () => { throw new TypeError('offline'); }) as typeof fetch;
    await expect(confirmPublished('v2', ['a:1'], [], 2, 1)).rejects.toThrow(/no answer from the service/);
  });
});

describe('the embedded baseline never shadows a published dataset', () => {
  beforeEach(async () => { await freshBrowser(); });
  it('a newer embedded snapshot replaces ds_orders once, and the published copy is fetched again afterwards', async () => {
    // a viewer that had already applied the published ds_orders under an older embedded snapshot label
    await saveDataset(published('ds_orders:all', 'v-published'));
    await markClean([published('ds_orders:all', 'v-published').meta]);
    await kvSet('snapshotSeededAt', '2026-10-01T00:00:00Z');
    await kvSet('snapshotVersion', 'snapshot-old');
    const s = await loadSync();
    s.shas['ds_orders:all'] = 'f'.repeat(64);
    s.versionId = 'v-published';
    await saveSync(s);

    await seedIfFirstOpen(); // the page now carries a newer embedded snapshot
    expect((await loadPayload('ds_orders:all'))!.records.map((r: any) => r.key)).toEqual(['EMBEDDED-1']); // the embedded copy replaced it, as designed
    const after = await loadSync();
    expect(after.shas['ds_orders:all']).toBeUndefined(); // ...so the sync no longer believes the published copy is applied
    expect(after.versionId).toBeNull(); // and will download it again instead of reporting "current"
    expect((await listMeta()).map((m) => m.id)).toEqual(['ds_orders:all']);
  });
});

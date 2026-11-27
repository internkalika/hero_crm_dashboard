import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FileStore } from '../server/store-file.js';
import { backupPrefix, copyPrefix } from '../server/blob-tools.js';

let dir: string;
let out: string;
let store: FileStore;
const enc = (s: string) => new TextEncoder().encode(s);
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-')); out = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-out-')); store = new FileStore(dir); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(out, { recursive: true, force: true }); });
async function seed(prefix: string) {
  await store.put(`${prefix}/datasets/aa.json.gz`, enc('dataset-a'), { contentType: 'application/octet-stream', ifNotExists: true });
  await store.put(`${prefix}/versions/v1/manifest.json`, enc('{"versionId":"v1"}'), { contentType: 'application/json', ifNotExists: true });
  await store.put(`${prefix}/current.json`, enc('{"schema":1,"versionId":"v1","publishedAt":"2026-11-02T00:00:00Z"}'), { contentType: 'application/json', ifNotExists: true });
  await store.put(`${prefix}/staging/u/0`, enc('leftover'), { contentType: 'application/octet-stream', overwrite: true });
  await store.put(`${prefix}/security/ratelimit/x.json`, enc('{}'), { contentType: 'application/json', overwrite: true });
}

describe('backup', () => {
  it('downloads every published object, skips upload leftovers and login counters, and verifies the files', async () => {
    await seed('crm-tracker/production');
    const r = await backupPrefix(store, 'crm-tracker/production', path.join(out, 'b'));
    expect(r).toMatchObject({ files: 3, verified: true, currentVersion: 'v1', problems: [] });
    expect(fs.readFileSync(path.join(out, 'b', 'datasets', 'aa.json.gz'), 'utf8')).toBe('dataset-a');
    expect(fs.existsSync(path.join(out, 'b', 'staging'))).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(out, 'b', 'BACKUP-MANIFEST.json'), 'utf8')).files['current.json'].bytes).toBeGreaterThan(0);
  });
  it('changes nothing in the store', async () => {
    await seed('crm-tracker/production');
    const before = (await store.list('')).map((o) => `${o.path}:${o.etag}`).sort();
    await backupPrefix(store, 'crm-tracker/production', path.join(out, 'b'));
    expect((await store.list('')).map((o) => `${o.path}:${o.etag}`).sort()).toEqual(before);
  });
});

describe('copy', () => {
  it('is a dry run unless told otherwise', async () => {
    await seed('crm-tracker/preview');
    const r = await copyPrefix(store, 'crm-tracker/preview', 'crm-tracker/production', false);
    expect(r).toMatchObject({ apply: false, objects: 3, copied: 3, refused: null, currentVersion: 'v1' });
    expect(await store.head('crm-tracker/production/current.json')).toBeNull();
  });
  it('copies create-only, current.json last, and the copy reads back identically', async () => {
    await seed('crm-tracker/preview');
    const r = await copyPrefix(store, 'crm-tracker/preview', 'crm-tracker/production', true);
    expect(r).toMatchObject({ apply: true, copied: 3, alreadyThere: 0 });
    for (const rel of ['datasets/aa.json.gz', 'versions/v1/manifest.json', 'current.json']) {
      expect(Buffer.from((await store.getBytes(`crm-tracker/production/${rel}`))!.bytes).toString()).toBe(Buffer.from((await store.getBytes(`crm-tracker/preview/${rel}`))!.bytes).toString());
    }
    expect(await store.head('crm-tracker/production/staging/u/0')).toBeNull();
  });
  it('refuses when the destination already has a published version (nothing is overwritten)', async () => {
    await seed('crm-tracker/preview');
    await seed('crm-tracker/production');
    await store.put('crm-tracker/production/current.json', enc('{"schema":1,"versionId":"LIVE"}'), { contentType: 'application/json', overwrite: true });
    const r = await copyPrefix(store, 'crm-tracker/preview', 'crm-tracker/production', true);
    expect(r.refused).toMatch(/already exists/);
    expect(Buffer.from((await store.getBytes('crm-tracker/production/current.json'))!.bytes).toString()).toContain('LIVE');
  });
  it('refuses when nothing is published at the source, or source and destination are the same', async () => {
    expect((await copyPrefix(store, 'crm-tracker/preview', 'crm-tracker/production', true)).refused).toMatch(/nothing is published/);
    expect((await copyPrefix(store, 'a', 'a/', true)).refused).toMatch(/same folder/);
  });
  it('is safe to run twice', async () => {
    await seed('crm-tracker/preview');
    await copyPrefix(store, 'crm-tracker/preview', 'crm-tracker/production', true);
    expect((await copyPrefix(store, 'crm-tracker/preview', 'crm-tracker/production', true)).refused).toMatch(/already exists/);
  });
});

// Read-only backup and copy-only migration of a published folder of the store. Nothing here deletes or overwrites anything.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PreconditionFailed, type Store } from './store.js';

const SKIP = (rel: string) => rel.startsWith('staging/') || rel.startsWith('security/'); // upload leftovers and login counters are not data
const sha = (b: Uint8Array) => crypto.createHash('sha256').update(b).digest('hex');
const norm = (p: string) => p.replace(/^\/+|\/+$/g, '');

export interface BackupReport {
  prefix: string;
  files: number;
  bytes: number;
  currentVersion: string | null;
  verified: boolean;
  problems: string[];
}

/** Downloads every published object under `prefix` into `outDir` (with a checksum list) and re-reads the files to verify them. */
export async function backupPrefix(store: Store, prefix: string, outDir: string): Promise<BackupReport> {
  const pre = norm(prefix) + '/';
  fs.mkdirSync(outDir, { recursive: true });
  const listed = (await store.list(pre)).filter((o) => !SKIP(o.path.slice(pre.length)));
  const sums: Record<string, { sha256: string; bytes: number }> = {};
  const problems: string[] = [];
  let bytes = 0;
  for (const o of listed) {
    const rel = o.path.slice(pre.length);
    const got = await store.getBytes(o.path);
    if (!got) { problems.push(`${rel}: listed but could not be read`); continue; }
    const file = path.join(outDir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, got.bytes);
    sums[rel] = { sha256: sha(got.bytes), bytes: got.bytes.byteLength };
    bytes += got.bytes.byteLength;
  }
  fs.writeFileSync(path.join(outDir, 'BACKUP-MANIFEST.json'), JSON.stringify({ prefix: norm(prefix), takenAt: new Date().toISOString(), files: sums }, null, 1));
  // verify what is on disk
  for (const [rel, s] of Object.entries(sums)) {
    const f = path.join(outDir, ...rel.split('/'));
    if (!fs.existsSync(f) || sha(fs.readFileSync(f)) !== s.sha256) problems.push(`${rel}: the file on disk does not match`);
  }
  let currentVersion: string | null = null;
  const cur = sums['current.json'] ? JSON.parse(fs.readFileSync(path.join(outDir, 'current.json'), 'utf8')) : null;
  if (cur) currentVersion = cur.versionId ?? null;
  return { prefix: norm(prefix), files: Object.keys(sums).length, bytes, currentVersion, verified: problems.length === 0, problems };
}

export interface CopyReport {
  from: string;
  to: string;
  apply: boolean;
  objects: number;
  copied: number;
  alreadyThere: number;
  refused: string | null;
  currentVersion: string | null;
}

/**
 * Copies the published folder `from` to `to` (create-only). Refuses when `to` already has an active version, so an existing published
 * dataset is never replaced. Datasets and manifests go first and `current.json` last: viewers switch only when everything is in place.
 * Without `apply` it only reports what it would do.
 */
export async function copyPrefix(store: Store, from: string, to: string, apply: boolean): Promise<CopyReport> {
  const src = norm(from) + '/';
  const dst = norm(to) + '/';
  const rep: CopyReport = { from: norm(from), to: norm(to), apply, objects: 0, copied: 0, alreadyThere: 0, refused: null, currentVersion: null };
  if (src === dst) return { ...rep, refused: 'Source and destination are the same folder.' };
  if (await store.head(`${dst}current.json`)) return { ...rep, refused: `${rep.to}/current.json already exists: a published version is there and will not be touched.` };
  const objs = (await store.list(src)).filter((o) => !SKIP(o.path.slice(src.length)));
  if (!objs.some((o) => o.path === `${src}current.json`)) return { ...rep, refused: `${rep.from}/current.json does not exist: nothing is published there.` };
  rep.objects = objs.length;
  const ordered = [...objs.filter((o) => o.path !== `${src}current.json`), ...objs.filter((o) => o.path === `${src}current.json`)];
  for (const o of ordered) {
    const rel = o.path.slice(src.length);
    const got = await store.getBytes(o.path);
    if (!got) throw new Error(`${rel} could not be read`);
    if (rel === 'current.json') rep.currentVersion = JSON.parse(new TextDecoder().decode(got.bytes)).versionId ?? null;
    if (!apply) { rep.copied++; continue; }
    try {
      await store.put(`${dst}${rel}`, got.bytes, { contentType: rel.endsWith('.json') ? 'application/json' : 'application/octet-stream', ifNotExists: true });
      const back = await store.getBytes(`${dst}${rel}`);
      if (!back || sha(back.bytes) !== sha(got.bytes)) throw new Error(`${rel} was written but does not read back identically`);
      rep.copied++;
    } catch (e) {
      if (e instanceof PreconditionFailed) rep.alreadyThere++;
      else throw e;
    }
  }
  return rep;
}

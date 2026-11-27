// Backup and copy-only migration of a published folder of the Blob store. Never deletes or overwrites.
//
//   status  <prefix>                       is something published there? which version?
//   backup  <prefix> <outDir>              download everything published under the prefix, verify it, write BACKUP-MANIFEST.json
//   copy    <fromPrefix> <toPrefix>        DRY RUN: what would be copied (add --apply to copy; refuses when <toPrefix> already has a version)
//
// Credentials: `vercel env pull .env.local` on a machine logged in to the project provides VERCEL_OIDC_TOKEN (valid for a few hours)
// and BLOB_STORE_ID. Nothing is stored; the token is used for this run only. For a local directory store set CRM_STORE_DIR instead.
//   npx vite-node scripts/blob-tools.ts backup crm-tracker/production ./backup-production
import fs from 'node:fs';
import { backupPrefix, copyPrefix } from '../server/blob-tools';
import { FileStore } from '../server/store-file';
import { VercelBlobStore } from '../server/store-vercel';
import type { Store } from '../server/store';

function env(file = '.env.local'): void {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*"?([^"\n]*)"?\s*$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

function open(): Store {
  env();
  if (process.env.CRM_STORE_DIR) return new FileStore(process.env.CRM_STORE_DIR);
  const storeId = process.env.BLOB_STORE_ID;
  const token = process.env.VERCEL_OIDC_TOKEN;
  if (!storeId || !token) throw new Error('Need BLOB_STORE_ID and VERCEL_OIDC_TOKEN (run `vercel env pull .env.local`), or CRM_STORE_DIR for a directory store.');
  return new VercelBlobStore({ storeId, getOidcToken: async () => token });
}

(async () => {
  const [cmd, a, b, ...rest] = process.argv.slice(2);
  const store = open();
  if (cmd === 'status' && a) {
    const cur = await store.getBytes(`${a.replace(/\/+$/, '')}/current.json`);
    console.log(cur ? `published: ${new TextDecoder().decode(cur.bytes)}` : `nothing is published under ${a}`);
  } else if (cmd === 'backup' && a && b) {
    const r = await backupPrefix(store, a, b);
    console.log(JSON.stringify(r, null, 1));
    process.exit(r.verified ? 0 : 1);
  } else if (cmd === 'copy' && a && b) {
    const r = await copyPrefix(store, a, b, rest.includes('--apply'));
    console.log(JSON.stringify(r, null, 1));
    if (!r.apply && !r.refused) console.log('\nDRY RUN: nothing was written. Add --apply to copy.');
    process.exit(r.refused ? 2 : 0);
  } else {
    console.error('usage: status <prefix> | backup <prefix> <outDir> | copy <from> <to> [--apply]');
    process.exit(1);
  }
})().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });

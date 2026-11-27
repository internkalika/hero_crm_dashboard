// Dealer reconciliation between the Dealer App and DataSense SFA, for the data a dashboard is showing.
// Read-only: it never writes, uploads or publishes anything.
//
//   npx vite-node --mode vercel scripts/reconcile-dealers.ts                     the data embedded in this build
//   npx vite-node --mode vercel scripts/reconcile-dealers.ts https://<site>      the latest PUBLISHED version of a site
//                                                                                (public /api/snapshot + /api/dataset, no login)
//   add a second argument to also write the reconciliation table as CSV:  ... https://<site> /path/table.csv
//   (use "-" as the first argument for the embedded data when you only want the CSV)
import fs from 'node:fs';
import { decodeSnapshot } from '../src/lib/store/snapshot';
import { decodeDataset } from '../src/lib/publish/codec';
import type { DatasetPayload } from '../src/lib/types';
import { emptyAppData } from '../src/lib/types';
import { buildCtx, buildView } from '../src/lib/metrics/landing';
import { dealerKeyOf, extractBracketId, normName } from '../src/lib/util/parse';

async function load(site: string | undefined): Promise<{ payloads: DatasetPayload[]; version: string }> {
  if (!site || site === '-') {
    const p = await decodeSnapshot();
    return { payloads: p, version: 'embedded baseline (no published version used)' };
  }
  const base = site.replace(/\/+$/, '');
  const st: any = await (await fetch(`${base}/api/snapshot`)).json();
  if (!st.configured || !st.version) throw new Error(`${base} has no published version: it shows the embedded baseline (snapshot says configured=${st.configured}, version=${st.version})`);
  const payloads: DatasetPayload[] = [];
  for (const d of st.version.datasets as Array<{ id: string; sha256: string }>) {
    const r = await fetch(`${base}/api/dataset?sha=${d.sha256}`);
    if (!r.ok) throw new Error(`dataset ${d.id}: HTTP ${r.status}`);
    payloads.push(await decodeDataset(new Uint8Array(await r.arrayBuffer())));
  }
  return { payloads, version: `published ${st.version.versionId} (${st.publishedAt})` };
}

(async () => {
  const [, , site, csvPath] = process.argv;
  const { payloads, version } = await load(site);
  const data: any = emptyAppData();
  const key: Record<string, string> = { dealer_orders: 'dealerLines', ds_orders: 'dsOrders' };
  for (const p of payloads) { data.datasets.push(p.meta); const k = key[p.meta.source]; if (k) data[k].push(...(p.records as any[])); }
  console.log(`DATA SOURCE: ${version}`);
  for (const p of payloads.filter((x) => key[x.meta.source])) console.log(`  ${p.meta.id}  records=${p.records.length}  ${p.meta.periodStart}..${p.meta.periodEnd}  ${p.meta.fileName}`);

  console.log('\nMATCH RULE (src/lib/ingest/orders.ts): Dealer App Outlet_ERP_ID  ==  the [code] in the DataSense dealer name; both through dealerKeyOf = trim, upper-case, leading zeros removed (numeric codes). Names are never used to match.');
  const app: any[] = data.dealerLines;
  const ds: any[] = data.dsOrders;

  // Dealer App outlets (by Outlet_ID: present even when the ERP code is missing)
  const outlets = new Map<string, { name: string; code: string | null; lines: number; months: Set<string>; dates: number }>();
  for (const l of app) {
    const k = l.outletId ?? l.dealerKey ?? l.outletName;
    const o = outlets.get(k) ?? { name: l.outletName, code: l.dealerKey ?? null, lines: 0, months: new Set<string>(), dates: 0 };
    o.lines++; if (l.month) o.months.add(l.month); if (l.orderDate) o.dates++;
    if (!o.code && l.dealerKey) o.code = l.dealerKey;
    outlets.set(k, o);
  }
  const dsByCode = new Map<string, { names: Set<string>; orders: number }>();
  for (const o of ds) { if (!o.dealerKey) continue; const e = dsByCode.get(o.dealerKey) ?? { names: new Set<string>(), orders: 0 }; e.names.add(o.dealerName); e.orders++; dsByCode.set(o.dealerKey, e); }
  const dsByName = new Map<string, Set<string>>();
  for (const [code, e] of dsByCode) for (const n of e.names) { const nk = normName(extractBracketId(n).name || n); (dsByName.get(nk) ?? dsByName.set(nk, new Set()).get(nk)!).add(code); }

  // funnel
  const ctx = buildCtx(data);
  const view = ctx ? buildView(ctx, { range: null, dealers: [], channel: 'both', models: [] }) : null;
  const withCode = [...outlets.values()].filter((o) => o.code);
  const withDs = withCode.filter((o) => dsByCode.has(o.code!));
  console.log('\nCOUNT AFTER EACH STEP');
  const rows: Array<[string, number | string]> = [
    ['Dealer App outlets in the file(s) (distinct Outlet_ID)', outlets.size],
    ['  ... with an Outlet_ERP_ID (can be matched)', withCode.length],
    ['  ... and with an order date (what the page uses)  = "common dealers" KPI', ctx ? ctx.dealers.length : 0],
    ['  ... of those, with at least one DataSense order under the same code (any date)', withDs.length],
    ['  ... of those, with a DataSense order inside the compared windows', view ? view.rows.filter((r) => r.ds.sub > 0).length : 0],
    ['  ... with a VALID order on both channels in the windows', view ? view.rows.filter((r) => r.app.valid > 0 && r.ds.valid > 0).length : 0],
    ['DataSense dealers with a code (distinct)', dsByCode.size],
    ['DataSense orders without a dealer code', ds.filter((o) => !o.dealerKey).length],
    ['Dealer App outlets without an ERP code', outlets.size - withCode.length],
  ];
  for (const [a, b] of rows) console.log(`  ${String(b).padStart(6)}  ${a}`);

  // table
  const csv: string[][] = [['Dealer name', 'Dealer App dealer code', 'DataSense dealer code', 'Available in Dealer App', 'Available in DataSense', 'Matching status', 'Reason for exclusion', 'Dataset version']];
  const verCell = version.replace(/\s+/g, ' ');
  console.log('\nRECONCILIATION (every Dealer App outlet)');
  for (const [outletId, o] of [...outlets.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name))) {
    const inDs = !!o.code && dsByCode.has(o.code);
    const cand = [...(dsByName.get(normName(o.name)) ?? [])].filter((c) => c !== o.code);
    let status = 'Matched', reason = '';
    if (!o.code) { status = 'Not matched'; reason = 'Outlet_ERP_ID is missing in the Dealer App file; the dealer cannot be matched and is left out of the page'; }
    else if (!inDs) { status = 'Dealer App only'; reason = cand.length ? `no DataSense order under code ${o.code}; a DataSense dealer with the same NAME has code ${cand.join(', ')} (name match is not validated, so not used)` : `no DataSense order under code ${o.code}`; }
    else if (!o.dates) { status = 'Matched, undated'; reason = 'no order date: left out of the date-based page'; }
    const dsCode = inDs ? o.code! : '';
    console.log(`  ${o.name.padEnd(34)} DA=${(o.code ?? '—').padEnd(7)} DS=${(dsCode || '—').padEnd(7)} inDA=yes inDS=${inDs ? 'yes' : 'no '} ${status}${reason ? ' — ' + reason : ''}  [${outletId}]`);
    csv.push([o.name, o.code ?? '', dsCode, 'Yes', inDs ? 'Yes' : 'No', status, reason, verCell]);
  }
  // DataSense dealers whose NAME equals a Dealer App name but whose code differs (the case "same dealer, different code")
  const appNames = new Set([...outlets.values()].map((o) => normName(o.name)));
  const clash: string[] = [];
  for (const [code, e] of dsByCode) for (const n of e.names) if (appNames.has(normName(extractBracketId(n).name || n)) && ![...outlets.values()].some((o) => o.code === code)) clash.push(`${n} [${code}]`);
  console.log(`\nDATASENSE DEALERS WITH THE SAME NAME AS A DEALER APP DEALER BUT A DIFFERENT CODE (not matched, not used): ${clash.length ? clash.join(' | ') : 'none'}`);
  for (const c of clash) csv.push([c.replace(/ \[.*$/, ''), '', c.replace(/^.*\[|\]$/g, ''), 'No', 'Yes', 'Name-only candidate (not validated)', 'DataSense dealer shares a name with a Dealer App dealer but not the code', verCell]);
  console.log(`DataSense-only dealers (no Dealer App outlet): ${[...dsByCode.keys()].filter((k) => ![...outlets.values()].some((o) => o.code === k)).length}`);
  if (csvPath) { fs.writeFileSync(csvPath, csv.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n') + '\n'); console.log(`\nCSV written: ${csvPath}`); }
})().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });

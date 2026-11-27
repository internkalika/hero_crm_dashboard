import { useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useData } from '../state/DataContext';
import { DataTable } from './DataTable';
import { Notice } from './ui';
import type { Col } from '../lib/export/excel';
import type { AppData } from '../lib/types';
import { DealerTableRow, dealerSets, overlapSummary, overlapTable, reconcile } from '../lib/metrics/dealerOverlap';
import type { View } from '../lib/metrics/landing';
import { fInt } from '../lib/export/format';

type Source = 'Vercel Blob' | 'Embedded' | 'Local';
const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Asia/Kolkata' }) + ' IST' : 'Never');

/**
 * Expandable data diagnostics for the Dealer App vs DataSense SFA page: where the data on screen came from (the published Blob version, the
 * data embedded in the page, or an unpublished local import), when it was published and fetched, why a fallback happened, and how every
 * dealer was matched. The dealer numbers come from the same sets as the KPIs, so the table and the figures reconcile by construction.
 */
export function DataDiagnostics({ view }: { view: View | null }) {
  const { data, published, provenance, refreshFromPublished, lastUpdated } = useData();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const sets = useMemo(() => view?.ctx.sets ?? dealerSets((data as AppData).dealerLines, (data as AppData).dsOrders), [view, data]);
  const rows = view?.rows ?? [];
  const summary = useMemo(() => view?.overlap ?? overlapSummary(sets, []), [view, sets]);
  const table = useMemo(() => overlapTable(sets, rows), [sets, rows]);
  const mismatch = useMemo(() => reconcile(sets, table), [sets, table]);

  const relevant = data.datasets.filter((d) => d.source === 'dealer_orders' || d.source === 'ds_orders');
  const sourceOf = (id: string): Source => (provenance.local.includes(id) ? 'Local' : provenance.published.includes(id) ? 'Vercel Blob' : 'Embedded');
  const sources = relevant.map((d) => sourceOf(d.id));
  const overall: string = !relevant.length ? 'None loaded' : sources.every((s) => s === 'Vercel Blob') ? 'Vercel Blob' : sources.includes('Local') ? `Local (unpublished changes in this browser)${sources.includes('Vercel Blob') ? ' + Vercel Blob' : ''}` : sources.includes('Vercel Blob') ? 'Vercel Blob + Embedded (some datasets are not in the published version)' : 'Embedded';

  // the time of the last check that worked: a failed attempt does not count as a fetch
  const lastFetched = published.error || published.state === 'offline' ? provenance.checkedAt : published.checkedAt ?? provenance.checkedAt;
  const fallback = published.error
    ? published.error
    : published.state === 'none' && published.configured
      ? 'Nothing has been published for this environment yet; the dashboards show the embedded data.'
      : published.state === 'offline'
        ? 'No publishing service on this copy; the dashboards show the data stored in this browser.'
        : 'None';

  const refresh = async () => {
    setBusy(true);
    setNote(null);
    try {
      const r = await refreshFromPublished();
      setNote(r.error ? r.error : r.state === 'none' ? 'Nothing is published yet.' : `Refreshed from published version ${r.versionId}${r.changed.length ? `: ${r.changed.length} dataset${r.changed.length === 1 ? '' : 's'} downloaded` : ''}${r.keptLocal.length ? `; ${r.keptLocal.length} kept because of unpublished local changes (${r.keptLocal.join(', ')})` : ''}.`);
    } finally {
      setBusy(false);
    }
  };

  const cols: Array<Col<DealerTableRow>> = [
    { id: 'name', header: 'Dealer name', value: (r) => r.name, width: 220 },
    { id: 'app', header: 'Dealer App code', value: (r) => r.appCode },
    { id: 'ds', header: 'DataSense code', value: (r) => r.dsCode },
    { id: 'inApp', header: 'In Dealer App', value: (r) => (r.inApp ? 'Yes' : 'No') },
    { id: 'inDs', header: 'In DataSense', value: (r) => (r.inDs ? 'Yes' : 'No') },
    { id: 'status', header: 'Matching status', value: (r) => r.status },
    { id: 'reason', header: 'Reason', value: (r) => r.reason, width: 320 },
    { id: 'ao', header: 'Dealer App orders (selected dates)', value: (r) => r.appOrders, format: 'int' },
    { id: 'do', header: 'DataSense orders (selected dates)', value: (r) => r.dsOrders, format: 'int' },
    { id: 'av', header: 'Dealer App valid', value: (r) => r.appValid, format: 'int' },
    { id: 'dv', header: 'DataSense valid', value: (r) => r.dsValid, format: 'int' },
    { id: 'ver', header: 'Dataset version', value: () => (published.versionId ? `published ${published.versionId}` : 'embedded / local'), hidden: true },
  ];
  const kv = (k: string, v: string | number, testid?: string) => (
    <div className="flex justify-between gap-3 border-b border-slate-100 py-1 text-[12.5px]">
      <span className="text-ink-2">{k}</span>
      <b className="tnum text-right text-ink" data-testid={testid}>{v}</b>
    </div>
  );

  return (
    <details className="lp-def" data-testid="data-diagnostics">
      <summary>Data diagnostics: where this data comes from and how dealers were matched</summary>
      <div className="lp-def-b space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className="btn btn-sm btn-primary" onClick={() => void refresh()} disabled={busy} data-testid="refresh-published">
            <RefreshCw size={12} className={busy ? 'animate-spin' : ''} aria-hidden /> Refresh from Published Data
          </button>
          {note && <span className="text-xs text-ink-2" role="status" data-testid="refresh-note">{note}</span>}
        </div>
        {published.error && <Notice tone="warn" title="The latest published data could not be retrieved">{published.error}</Notice>}

        <div className="grid gap-x-8 gap-y-0 md:grid-cols-2">
          <div>
            {kv('Current data source', overall, 'diag-source')}
            {kv('Active published version', published.versionId ?? 'None (no published version applied)', 'diag-version')}
            {kv('Last published', when(published.publishedAt), 'diag-published')}
            {kv('Last fetched (last successful)', when(lastFetched), 'diag-fetched')}
            {kv('Last attempt', when(published.checkedAt))}
            {kv('Last updated shown in the header', lastUpdated.at ? `${when(lastUpdated.at)} (${lastUpdated.source === 'published' ? 'published version' : 'embedded data'})` : 'Not available')}
            {kv('Fallback reason / API error', fallback, 'diag-fallback')}
          </div>
          <div>
            {kv('Dealer App records (order lines)', fInt(sets.appRecords), 'diag-app-records')}
            {kv('DataSense records (orders)', fInt(sets.dsRecords), 'diag-ds-records')}
            {kv('Unique Dealer App dealers (ERP codes)', fInt(summary.appDealers), 'diag-app-dealers')}
            {kv('Unique DataSense dealers (dealer codes)', fInt(summary.dsDealers), 'diag-ds-dealers')}
            {kv('Matched: common to both platforms', fInt(summary.common), 'diag-common')}
            {kv('Unmatched: Dealer App only', fInt(summary.appOnly), 'diag-app-only')}
            {kv('Unmatched: DataSense only', fInt(summary.dsOnly), 'diag-ds-only')}
            {kv('Dealer App outlets with a missing or invalid ERP ID', fInt(summary.missingErp), 'diag-missing-erp')}
            {kv('DataSense orders without a dealer code', fInt(sets.dsMissingCode), 'diag-ds-missing')}
          </div>
        </div>

        <div>
          <div className="mb-1 text-[12.5px] font-semibold text-ink">Dealer counts and what each one covers</div>
          <ul className="list-disc space-y-0.5 pl-5 text-[12px] text-ink-2">
            <li><b>Common dealers {fInt(summary.common)}</b>: normalised Dealer App ERP codes that are also DataSense dealer codes (all dates, no filters). Matching never uses a name.</li>
            <li><b>Common active dealers {view ? fInt(summary.commonActive) : '—'}</b>: common dealers with at least one submitted order on either platform in the selected dates{view ? '' : ' (not available: no common dealers)'}.</li>
            <li><b>Dealers with valid orders on both platforms {view ? fInt(summary.bothValid) : '—'}</b>: common dealers with a valid order on both platforms in the selected dates (the page's dealer and model filters apply).</li>
            <li><b>Dealer App exclusive {fInt(summary.appOnly)}</b>, <b>DataSense exclusive {fInt(summary.dsOnly)}</b>, <b>missing or invalid ERP IDs {fInt(summary.missingErp)}</b>: all dates, no filters.</li>
          </ul>
        </div>

        <div>
          <div className="mb-1 text-[12.5px] font-semibold text-ink">Datasets behind this page</div>
          <table className="lp-mt">
            <thead><tr><th>Dataset</th><th>File</th><th>Records</th><th>Period</th><th>Source</th></tr></thead>
            <tbody>
              {relevant.map((d) => (
                <tr key={d.id}><td>{d.id}</td><td>{d.fileName}</td><td>{fInt(d.validCount)}</td><td>{d.periodStart ?? '—'} to {d.periodEnd ?? '—'}</td><td data-testid={`src-${d.id}`}>{sourceOf(d.id)}</td></tr>
              ))}
              {!relevant.length && <tr><td colSpan={5}>No Dealer App or DataSense order dataset is loaded.</td></tr>}
            </tbody>
          </table>
        </div>

        {sets.appMissingErp.length > 0 && (
          <Notice tone="warn" title={`${sets.appMissingErp.length} Dealer App outlet${sets.appMissingErp.length === 1 ? ' has' : 's have'} no usable ERP ID and cannot be matched`}>
            {sets.appMissingErp.map((m) => `${m.name} (outlet ${m.outletId}, ${m.lines} lines)`).join('; ')}
          </Notice>
        )}
        {sets.nameCandidates.length > 0 && (
          <Notice tone="info" title="Same name, different code (not matched, needs a person to validate)">
            {sets.nameCandidates.map((c) => `Dealer App “${c.appName}” [${c.appCode}] and DataSense ${c.dsName}`).join('; ')}
          </Notice>
        )}

        {mismatch.length === 0 ? (
          <div className="text-[12px] text-ink-3" data-testid="diag-reconciled">Reconciled: the table below holds {fInt(table.filter((r) => r.status === 'Common').length)} common dealers, exactly the figure above.</div>
        ) : (
          <Notice tone="warn" title="The table and the counts disagree">{mismatch.join('; ')}</Notice>
        )}
        <DataTable title="Dealer reconciliation" rows={table} columns={cols} getRowId={(r) => r.key} exportName="dealer_reconciliation" pageSize={25} searchPlaceholder="Search dealers or codes…" initialSort={{ id: 'status' }} />
      </div>
    </details>
  );
}

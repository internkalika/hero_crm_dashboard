// Which dealers are in the Dealer App, which in DataSense SFA, and which in both.
//
// The only identifier used to match is the ERP dealer code: the Dealer App `Outlet_ERP_ID` and the `[code]` inside the DataSense dealer name,
// both normalised with dealerKeyOf (trimmed, upper-case, leading zeros removed from numeric codes). Names are never used to match: a DataSense
// dealer that merely shares a name with a Dealer App dealer is listed as a candidate for a person to validate, nothing more.
//
// Everything here is counted from the records handed in; no number is fixed in the code.
import { dealerKeyOf, normName } from '../util/parse';

export interface AppLineLike {
  dealerKey: string | null;
  outletId?: string | null;
  outletName?: string | null;
}
export interface DsOrderLike {
  dealerKey: string | null;
  dealerName?: string | null;
}

/** a code that identifies a dealer: not blank, not "0", and not one of the name-derived stand-ins some pages use */
export const validErp = (v: unknown): string | null => {
  const k = dealerKeyOf(v);
  return k && !k.startsWith('NAME:') ? k : null;
};

export interface DealerSets {
  appRecords: number;
  dsRecords: number;
  /** normalised ERP code -> Dealer App dealer */
  app: Map<string, { name: string; lines: number }>;
  /** normalised ERP code -> DataSense dealer */
  ds: Map<string, { names: string[]; orders: number }>;
  /** codes present in both systems, ascending */
  common: string[];
  appOnly: string[];
  dsOnly: string[];
  /** Dealer App outlets without a usable ERP code: they cannot be matched to anything */
  appMissingErp: Array<{ outletId: string; name: string; lines: number }>;
  /** DataSense orders whose dealer name carries no usable [code] */
  dsMissingCode: number;
  /** DataSense dealers that share a NAME with a Dealer App dealer but not its code (never matched automatically) */
  nameCandidates: Array<{ appCode: string; appName: string; dsCode: string; dsName: string }>;
}

export function dealerSets(lines: AppLineLike[], orders: DsOrderLike[]): DealerSets {
  const app = new Map<string, { name: string; lines: number }>();
  const missing = new Map<string, { outletId: string; name: string; lines: number }>();
  for (const l of lines) {
    const k = validErp(l.dealerKey);
    if (k) {
      const e = app.get(k) ?? { name: l.outletName ?? k, lines: 0 };
      e.lines++;
      app.set(k, e);
    } else {
      const id = l.outletId ?? l.outletName ?? '(unknown outlet)';
      const e = missing.get(id) ?? { outletId: id, name: l.outletName ?? id, lines: 0 };
      e.lines++;
      missing.set(id, e);
    }
  }
  const ds = new Map<string, { names: string[]; orders: number }>();
  let dsMissingCode = 0;
  for (const o of orders) {
    const k = validErp(o.dealerKey);
    if (!k) {
      dsMissingCode++;
      continue;
    }
    const e = ds.get(k) ?? { names: [], orders: 0 };
    e.orders++;
    const n = (o.dealerName ?? '').trim();
    if (n && !e.names.includes(n)) e.names.push(n);
    ds.set(k, e);
  }
  const sorted = (xs: Iterable<string>) => [...xs].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const common = sorted([...app.keys()].filter((k) => ds.has(k)));
  const appOnly = sorted([...app.keys()].filter((k) => !ds.has(k)));
  const dsOnly = sorted([...ds.keys()].filter((k) => !app.has(k)));
  const byName = new Map<string, string[]>();
  for (const [code, e] of app) {
    const n = normName(e.name);
    if (n) (byName.get(n) ?? byName.set(n, []).get(n)!).push(code);
  }
  const nameCandidates: DealerSets['nameCandidates'] = [];
  for (const code of dsOnly) for (const dsName of ds.get(code)!.names) {
    for (const appCode of byName.get(normName(dsName.replace(/\s*\[[^\]]*\]\s*$/, ''))) ?? []) nameCandidates.push({ appCode, appName: app.get(appCode)!.name, dsCode: code, dsName });
  }
  return { appRecords: lines.length, dsRecords: orders.length, app, ds, common, appOnly, dsOnly, appMissingErp: [...missing.values()], dsMissingCode, nameCandidates };
}

/** The numbers shown as KPIs. Set-based figures (first six) cover all the data; the last two follow the selected dates and page filters. */
export interface OverlapSummary {
  /** unique normalised Dealer App ERP codes */
  appDealers: number;
  /** unique DataSense dealer codes */
  dsDealers: number;
  /** intersection of the two sets */
  common: number;
  /** only in the Dealer App */
  appOnly: number;
  /** only in DataSense */
  dsOnly: number;
  /** Dealer App outlets with a missing or invalid ERP code */
  missingErp: number;
  /** common dealers with at least one submitted order, on either platform, in the selected dates */
  commonActive: number;
  /** common dealers with a valid order on BOTH platforms in the selected dates */
  bothValid: number;
  /** false when DataSense orders are not loaded: the overlap cannot be computed */
  available: boolean;
}

export interface OverlapRowLike {
  key: string;
  app: { sub: number; valid: number };
  ds: { sub: number; valid: number };
}

export function overlapSummary(sets: DealerSets, rows: OverlapRowLike[]): OverlapSummary {
  const common = new Set(sets.common);
  const inScope = rows.filter((r) => common.has(r.key));
  return {
    appDealers: sets.app.size,
    dsDealers: sets.ds.size,
    common: sets.common.length,
    appOnly: sets.appOnly.length,
    dsOnly: sets.dsOnly.length,
    missingErp: sets.appMissingErp.length,
    commonActive: inScope.filter((r) => r.app.sub > 0 || r.ds.sub > 0).length,
    bothValid: inScope.filter((r) => r.app.valid > 0 && r.ds.valid > 0).length,
    available: sets.dsRecords > 0,
  };
}

export type DealerStatus = 'Common' | 'Dealer App only' | 'DataSense only' | 'No ERP ID';
export interface DealerTableRow {
  key: string;
  name: string;
  appCode: string;
  dsCode: string;
  inApp: boolean;
  inDs: boolean;
  status: DealerStatus;
  reason: string;
  /** in the selected dates (common dealers only) */
  appOrders: number | null;
  dsOrders: number | null;
  appValid: number | null;
  dsValid: number | null;
}

/** One row per dealer of either system, built from the same sets as the KPIs, so the table and the numbers always reconcile. */
export function overlapTable(sets: DealerSets, rows: OverlapRowLike[], includeDsOnly = true): DealerTableRow[] {
  const by = new Map(rows.map((r) => [r.key, r]));
  const out: DealerTableRow[] = [];
  const cand = new Map<string, string[]>();
  for (const c of sets.nameCandidates) (cand.get(c.appCode) ?? cand.set(c.appCode, []).get(c.appCode)!).push(c.dsName);
  for (const code of [...sets.common, ...sets.appOnly]) {
    const a = sets.app.get(code)!;
    const isCommon = sets.ds.has(code);
    const r = isCommon ? by.get(code) : undefined;
    out.push({
      key: code,
      name: a.name,
      appCode: code,
      dsCode: isCommon ? code : '',
      inApp: true,
      inDs: isCommon,
      status: isCommon ? 'Common' : 'Dealer App only',
      reason: isCommon ? '' : `No DataSense order under code ${code}${cand.has(code) ? `; same name in DataSense under ${cand.get(code)!.join(', ')} (not validated, not used)` : ''}`,
      appOrders: r ? r.app.sub : null,
      dsOrders: r ? r.ds.sub : null,
      appValid: r ? r.app.valid : null,
      dsValid: r ? r.ds.valid : null,
    });
  }
  for (const m of sets.appMissingErp) {
    out.push({ key: `outlet:${m.outletId}`, name: m.name, appCode: '', dsCode: '', inApp: true, inDs: false, status: 'No ERP ID', reason: 'The Dealer App file has no usable Outlet_ERP_ID for this outlet, so it cannot be matched', appOrders: null, dsOrders: null, appValid: null, dsValid: null });
  }
  if (includeDsOnly) {
    for (const code of sets.dsOnly) {
      const d = sets.ds.get(code)!;
      out.push({ key: `ds:${code}`, name: d.names[0] ?? code, appCode: '', dsCode: code, inApp: false, inDs: true, status: 'DataSense only', reason: 'Not a Dealer App dealer', appOrders: null, dsOrders: null, appValid: null, dsValid: null });
    }
  }
  return out;
}

/** The table must say exactly what the KPIs say. Returns the mismatches (empty when they reconcile). */
export function reconcile(sets: DealerSets, table: DealerTableRow[]): string[] {
  const bad: string[] = [];
  const n = (s: DealerStatus) => table.filter((r) => r.status === s).length;
  if (n('Common') !== sets.common.length) bad.push(`common: table ${n('Common')} vs ${sets.common.length}`);
  if (n('Dealer App only') !== sets.appOnly.length) bad.push(`Dealer App only: table ${n('Dealer App only')} vs ${sets.appOnly.length}`);
  if (n('No ERP ID') !== sets.appMissingErp.length) bad.push(`no ERP ID: table ${n('No ERP ID')} vs ${sets.appMissingErp.length}`);
  if (table.some((r) => r.status === 'DataSense only') && n('DataSense only') !== sets.dsOnly.length) bad.push(`DataSense only: table ${n('DataSense only')} vs ${sets.dsOnly.length}`);
  if (table.filter((r) => r.inApp && r.appCode).length !== sets.app.size) bad.push('Dealer App dealers differ');
  return bad;
}

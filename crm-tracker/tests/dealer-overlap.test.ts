import { describe, expect, it } from 'vitest';
import { emptyAppData } from '../src/lib/types';
import { appLine, build, dsOrder } from './dealer-fixtures';
import { dealerSets, overlapSummary, overlapTable, reconcile, validErp } from '../src/lib/metrics/dealerOverlap';
import { buildCtx, buildView } from '../src/lib/metrics/landing';
import { dealerKeyOf } from '../src/lib/util/parse';
import type { AppData } from '../src/lib/types';

const view = (d: AppData, range: { from: string; to: string } | null = null) => buildView(buildCtx(d)!, { range, dealers: [], channel: 'both', models: [] });

describe.each([11, 22, 30])('simulated published data with %i common dealers', (n) => {
  const shape = { common: n, appOnly: 3, dsOnly: 7, missingErp: 2 };
  const d = build(shape);
  const sets = dealerSets(d.dealerLines, d.dsOrders);

  it('counts every figure from the data', () => {
    const v = view(d);
    expect(v.overlap).toMatchObject({ appDealers: n + 3, dsDealers: n + 7, common: n, appOnly: 3, dsOnly: 7, missingErp: 2, available: true });
    expect(v.overlap.commonActive).toBe(n);
    expect(v.overlap.bothValid).toBe(n);
  });
  it('the page scope is the intersection, not every Dealer App dealer', () => {
    const ctx = buildCtx(d)!;
    expect(ctx.dealers).toHaveLength(n);
    expect(ctx.dealers.every((x) => sets.common.includes(x.key))).toBe(true);
    const v = buildView(ctx, { range: null, dealers: [], channel: 'both', models: [] });
    expect(v.rows).toHaveLength(n);
    expect(v.app.active).toBeLessThanOrEqual(n);
  });
  it('the detail table reconciles with the KPIs', () => {
    const v = view(d);
    const table = overlapTable(v.ctx.sets, v.rows);
    expect(reconcile(v.ctx.sets, table)).toEqual([]);
    expect(table.filter((r) => r.status === 'Common')).toHaveLength(v.overlap.common);
    expect(table.filter((r) => r.status === 'Dealer App only')).toHaveLength(v.overlap.appOnly);
    expect(table.filter((r) => r.status === 'DataSense only')).toHaveLength(v.overlap.dsOnly);
    expect(table.filter((r) => r.status === 'No ERP ID')).toHaveLength(v.overlap.missingErp);
    expect(table.find((r) => r.status === 'No ERP ID')!.reason).toMatch(/Outlet_ERP_ID/);
  });
  it('activity figures follow the selected dates; the set figures do not', () => {
    const oct = view(d, { from: '2026-10-01', to: '2026-10-31' });
    const dec = buildCtx(d) ? view(d, { from: '2026-11-01', to: '2026-11-30' }) : null;
    expect(oct.overlap.common).toBe(n);
    expect(oct.overlap.commonActive).toBe(n);
    expect(dec!.overlap.common).toBe(n);
    expect(dec!.overlap.bothValid).toBe(n);
    const none = view(d, { from: '2026-10-20', to: '2026-10-31' }); // after the Dealer App export of October ended
    expect(none.overlap.common).toBe(n);
    expect(none.overlap.commonActive).toBe(0); // no dealer ordered in those dates
    expect(none.overlap.bothValid).toBe(0);
  });
});

describe('matching rules', () => {
  it('leading zeros, case, spaces and decimal suffixes do not break a match', () => {
    const d = emptyAppData();
    d.dealerLines.push(appLine(dealerKeyOf('000123'), 'A', 'o1', '2026-10-05'), appLine(dealerKeyOf(' ab-9 '), 'B', 'o2', '2026-10-05'), appLine(dealerKeyOf('77.0'), 'C', 'o3', '2026-10-05'));
    d.dsOrders.push(dsOrder(dealerKeyOf('123'), 'A', '2026-10-06'), dsOrder(dealerKeyOf('AB-9'), 'B', '2026-10-06'), dsOrder(dealerKeyOf('0077'), 'C', '2026-10-06'));
    expect(dealerSets(d.dealerLines, d.dsOrders).common).toEqual(['77', '123', 'AB-9']);
  });
  it('re-normalises codes that were stored un-normalised (older published data)', () => {
    const sets = dealerSets([{ dealerKey: '000123', outletName: 'A', outletId: 'o' }], [{ dealerKey: '123', dealerName: 'A [123]' }]);
    expect(sets.common).toEqual(['123']);
  });
  it('never matches on a name alone: a same-named DataSense dealer with another code is only a candidate', () => {
    const d = emptyAppData();
    d.dealerLines.push(appLine('14035', 'Popular Cycle Company', 'o1', '2026-10-05'));
    d.dsOrders.push(dsOrder('1714', 'POPULAR CYCLE COMPANY', '2026-10-06'));
    const sets = dealerSets(d.dealerLines, d.dsOrders);
    expect(sets.common).toEqual([]);
    expect(sets.appOnly).toEqual(['14035']);
    expect(sets.nameCandidates).toEqual([{ appCode: '14035', appName: 'Popular Cycle Company', dsCode: '1714', dsName: 'POPULAR CYCLE COMPANY [1714]' }]);
    const t = overlapTable(sets, []);
    expect(t.find((r) => r.status === 'Dealer App only')!.reason).toMatch(/same name.*not validated, not used/);
  });
  it('missing, zero and name-derived codes are reported as missing, not matched', () => {
    expect(validErp(null)).toBeNull();
    expect(validErp('0')).toBeNull();
    expect(validErp('')).toBeNull();
    expect(validErp('name:Some Dealer')).toBeNull();
    const sets = dealerSets([{ dealerKey: null, outletId: 'o1', outletName: 'X' }, { dealerKey: '0', outletId: 'o2', outletName: 'Y' }], [{ dealerKey: null, dealerName: 'Z' }]);
    expect(sets.appMissingErp.map((m) => m.outletId)).toEqual(['o1', 'o2']);
    expect(sets.dsMissingCode).toBe(1);
  });
  it('without DataSense orders no overlap is claimed', () => {
    const d = emptyAppData();
    d.dealerLines.push(appLine('1', 'A', 'o', '2026-10-05'));
    const ctx = buildCtx(d)!;
    expect(ctx.overlapAvailable).toBe(false);
    const v = buildView(ctx, { range: null, dealers: [], channel: 'both', models: [] });
    expect(v.overlap.available).toBe(false);
  });
  it('a dealer that is only in the Dealer App never inflates the common count, and an unmatched dealer is not dropped from the table', () => {
    const d = build({ common: 4, appOnly: 5 });
    const v = view(d);
    expect(v.overlap.common).toBe(4);
    expect(overlapTable(v.ctx.sets, v.rows).filter((r) => r.status === 'Dealer App only')).toHaveLength(5);
  });
  it('overlapSummary counts valid-on-both only where both channels have a valid order', () => {
    const sets = dealerSets([{ dealerKey: '1', outletName: 'A', outletId: 'o' }, { dealerKey: '2', outletName: 'B', outletId: 'p' }], [{ dealerKey: '1', dealerName: 'A' }, { dealerKey: '2', dealerName: 'B' }]);
    const s = overlapSummary(sets, [{ key: '1', app: { sub: 2, valid: 1 }, ds: { sub: 1, valid: 1 } }, { key: '2', app: { sub: 1, valid: 0 }, ds: { sub: 0, valid: 0 } }]);
    expect(s).toMatchObject({ common: 2, commonActive: 2, bothValid: 1 });
  });
});

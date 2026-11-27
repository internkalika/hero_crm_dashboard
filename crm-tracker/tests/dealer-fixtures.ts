import type { AppData, DealerOrderLine, DsOrder } from '../src/lib/types';
import { emptyAppData } from '../src/lib/types';
import { dealerKeyOf } from '../src/lib/util/parse';

/* Simulated published datasets. Every count below comes from the parameters; the code under test fixes none. */
let seq = 0;
export const appLine = (code: string | null, name: string, outlet: string, date: string, over: Partial<DealerOrderLine> = {}): DealerOrderLine => {
  seq += 1;
  return { key: `O${seq}`, datasetId: 'x', rowNo: seq, period: date.slice(0, 7), zone: 'West', city: 'Pune', warehouse: null, outletId: outlet, outletName: name, dealerKey: code, beat: null, sku: 'M', skuCode: 'M', brand: 'Model A', category: 'Cycle', orderId: `O${seq}`, sapOrderId: null, orderDate: date, month: date.slice(0, 7), status: 'fulfilled', rawStatus: 'Fulfilled', qty: 1, unitPrice: 100, amount: 100, invoiceId: null, invoiceDate: null, fulfilledAmount: null, fulfilledDate: null, fulfilledQty: null, lineStatus: 'fulfilled', ...over };
};
export const dsOrder = (code: string | null, name: string, date: string, over: Partial<DsOrder> = {}): DsOrder => {
  seq += 1;
  return { key: `S${seq}`, datasetId: 'ds', rowNo: 1, orderNo: `S${seq}`, idFormat: 'datasense', orderDate: date, month: date.slice(0, 7), invoiceNo: null, dealerName: code ? `${name} [${code}]` : name, dealerKey: code, employeeName: null, employeeId: null, role: null, city: 'Pune', value: 500, cyclesQty: 1, cyclesValue: 500, sparesValue: 0, sparesQty: 0, rawStatus: 'Open', statusGroup: 'open', flags: [], ...over };
};

export interface Shape { common: number; appOnly?: number; dsOnly?: number; missingErp?: number }
/** `common` dealers in both systems, `appOnly` only in the Dealer App, `dsOnly` only in DataSense, `missingErp` Dealer App outlets with no code */
export function build(s: Shape): AppData {
  const d = emptyAppData();
  for (let i = 0; i < s.common; i++) {
    const code = String(1000 + i);
    // the Dealer App carries the code padded and in odd shapes; DataSense carries it plain: they must still meet
    const appCode = i % 3 === 0 ? dealerKeyOf(`  000${code} `) : i % 3 === 1 ? dealerKeyOf(`${code}.0`) : dealerKeyOf(code);
    d.dealerLines.push(appLine(appCode, `Common Dealer ${i}`, `OUT-C${i}`, '2026-10-05'), appLine(appCode, `Common Dealer ${i}`, `OUT-C${i}`, '2026-11-05'));
    d.dsOrders.push(dsOrder(dealerKeyOf(code), `COMMON DEALER ${i}`, '2026-10-05'), dsOrder(dealerKeyOf(code), `COMMON DEALER ${i}`, '2026-11-05'));
  }
  for (let i = 0; i < (s.appOnly ?? 0); i++) d.dealerLines.push(appLine(String(5000 + i), `App Only ${i}`, `OUT-A${i}`, '2026-10-07'));
  for (let i = 0; i < (s.dsOnly ?? 0); i++) d.dsOrders.push(dsOrder(String(9000 + i), `DS Only ${i}`, '2026-10-08'));
  for (let i = 0; i < (s.missingErp ?? 0); i++) d.dealerLines.push(appLine(null, `No Erp ${i}`, `OUT-M${i}`, '2026-10-09'));
  return d;
}

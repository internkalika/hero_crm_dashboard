// SYNTHETIC files for the common-dealer end-to-end test: 11 new dealers in December, 8 more in January (fictional, codes 9100001-9100019).
// The Dealer App carries some codes zero-padded (009100003) while DataSense carries them plain: they must still match.
//   node tools/compat/make-dealer-fixtures.cjs
const fs = require('node:fs');
const path = require('node:path');
const OUT = path.join(__dirname, 'fixtures', 'dealers');
fs.mkdirSync(OUT, { recursive: true });
const AH = ['Zone', 'City', 'Mapped_Warehouse_Name', 'Outlet_ID', 'Outlet_Name', 'Outlet_ERP_ID', 'Beat', 'SKU', 'SKU_Code', 'Sku_Brand', 'Category', 'Order_ID', 'SAP_Order_ID', 'Order_Date', 'Order_Status', 'Order_Quantity', 'Unitprice', 'Amount', 'Invoice_Id', 'Invoice_Date', 'Fulfilled_Amount', 'Fulfilled_Date', 'Fulfilled_Quantity', 'Sku_Wise_Fulfilled_Status'];
const DH = ['Order NO', 'Order Date', 'Invoice NO', 'Dealer Name', 'Employee Name', 'Role', 'city', 'value of Order', 'Cycles volume', 'Cycles value', 'spares value', 'spares volume', 'Status'];
const q = (v) => `"${String(v).replace(/"/g, '""')}"`;
const csv = (h, rows) => [h, ...rows].map((r) => r.map(q).join(',')).join('\n') + '\n';
function files(tag, month, from, to) {
  const app = [], ds = [];
  for (let c = from; c <= to; c++) {
    const name = `Synthetic Dealer ${c}`;
    const appCode = c % 3 === 0 ? `00${c}` : String(c); // some zero-padded
    app.push(['West', 'Pune', 'WH-1', `OUT-${c}`, name, appCode, 'B1', 'Model A 26T', 'A26', 'Model A', 'Cycle', `${tag}-${c}`, '', `${month}-03`, 'Fulfilled', 2, 5000, 10000, '', '', '', '', '', 'fulfilled']);
    ds.push([`${tag}-${c}`, `${month}-03`, '', `${name.toUpperCase()} [${c}]`, 'Test Employee', 'RSE', 'Pune', 8000, 1, 8000, 0, 0, 'Open']);
  }
  fs.writeFileSync(path.join(OUT, `DealerAppOrders-${tag}.csv`), csv(AH, app));
  fs.writeFileSync(path.join(OUT, `Order Punched Report - Datasense - ${tag.toLowerCase()}.csv`), csv(DH, ds));
}
files('DEC', '2026-12', 9100001, 9100011);  // 11 dealers
files('JAN', '2027-01', 9100012, 9100019);  // 8 more dealers
console.log('written to', OUT);

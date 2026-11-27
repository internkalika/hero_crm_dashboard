// Browser end-to-end for the common-dealer count, the data diagnostics and the published-data warning, against the local server
// (a directory plays the Blob store; the data are synthetic files, never real CRM data).
//   npm run build:vercel && node tools/compat/make-dealer-fixtures.cjs && node tools/compat/e2e_dealers.cjs
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../..');
const PORT = 4180;
const BASE = `http://localhost:${PORT}`;
const SECRET = 'correct horse battery staple';
const EMAIL = 'intern.kalika@herocycles.com';
const FX = path.join(__dirname, 'fixtures', 'dealers');
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const text = (p) => p.evaluate(() => document.body.innerText);
const waitText = async (p, re, ms = 60000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (re.test(await text(p))) return Date.now() - t0; await sleep(400); } return null; };
const signIn = async (p) => { await p.fill('#admin-email', EMAIL); await p.fill('#admin-password', SECRET); await p.click('button:has-text("Sign in")'); await sleep(2500); };
const trendText = async (p) => p.locator('#lp-trends').evaluate((e) => e.textContent).catch(() => '');
const rangeLabel = (p) => p.locator('[data-testid=range-label]').first().innerText().catch(() => '');
const lastUpd = (p) => p.locator('[data-testid=last-updated]').first();
const today = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });

async function startServer(store) {
  const proc = spawn('npx', ['vite-node', 'scripts/dev-server.ts'], { cwd: ROOT, detached: true, env: { ...process.env, PORT: String(PORT), CRM_STORE_DIR: store, CRM_ADMIN_SECRET: SECRET, CRM_SESSION_SECRET: 's'.repeat(48), CRM_PUBLISH_PEPPER: 'p'.repeat(48) } });
  let log = ''; proc.stdout.on('data', (d) => (log += d)); proc.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 100 && !log.includes('dev server on'); i++) await sleep(300);
  if (!log.includes('dev server on')) throw new Error('server did not start: ' + log);
  return proc;
}

/** Imports files through the wizard. modes: { 'text in the row label': 'skip' | 'replace' | 'merge' } applied on the mode step. */
async function importFiles(p, files, modes = {}) {
  await p.goto(`${BASE}/import`); await sleep(1500);
  await p.setInputFiles('input[type=file]', files.map((f) => path.join(FX, f))); await sleep(2500);
  const seen = { rows: [], plans: [], done: '' };
  for (let i = 0; i < 8; i++) {
    const sels = p.locator('select[aria-label^="How to import"]');
    const n = await sels.count();
    if (n) {
      for (let k = 0; k < n; k++) {
        const label = await sels.nth(k).getAttribute('aria-label');
        seen.rows.push(label);
        seen.plans.push({ label, value: await sels.nth(k).inputValue(), options: await sels.nth(k).locator('option').allInnerTexts() });
        for (const [needle, mode] of Object.entries(modes)) if (label.includes(needle)) await sels.nth(k).selectOption({ value: mode });
      }
      seen.stepText = await text(p);
      for (let k = 0, m = await p.locator('main input[type=checkbox]').count(); k < m; k++) { const c = p.locator('main input[type=checkbox]').nth(k); if (!(await c.isChecked())) await c.check().catch(() => {}); }
    }
    const next = p.locator('main button', { hasText: /^\s*(Next|Apply import)\b/ }).first();
    for (let w = 0; w < 40 && (await next.count()) && (await next.isDisabled()); w++) await sleep(500);
    if (!(await next.count()) || (await next.isDisabled())) { seen.stalled = (await text(p)).replace(/\s+/g, ' ').slice(0, 300); break; }
    const label = (await next.innerText()).trim();
    await next.click(); await sleep(label === 'Apply import' ? 3500 : 1300);
    if (label === 'Apply import') break;
  }
  seen.done = await text(p);
  return seen;
}
async function publish(p, note) {
  await p.goto(`${BASE}/admin`); await sleep(2500);
  await p.click('button:has-text("Review and publish")'); await sleep(5000);
  await p.fill('#pub-note', note);
  const go = p.locator('button', { hasText: /Publish \d+ datasets?/ }).first();
  await go.waitFor({ timeout: 120000 }).catch(async (e) => { console.log('REVIEW DIALOG:', ((await p.locator('[role=dialog]').innerText().catch(() => '')) || (await text(p))).replace(/\s+/g, ' ').slice(0, 1200)); throw e; });
  await go.click();
  return waitText(p, /Published\. Everyone/);
}
const refocus = async (p) => { await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await sleep(4000); };


const chip = async (p) => (await p.locator('.lp-chip.red').first().innerText().catch(() => '')).trim();
const diag = async (p, id) => (await p.locator(`[data-testid=${id}]`).first().innerText().catch(() => '')).trim();
const openDiag = async (p) => { const d = p.locator('[data-testid=data-diagnostics]'); if ((await d.count()) && (await d.getAttribute('open').catch(() => null)) === null) await d.locator('summary').click(); await sleep(400); };
const home = async (p) => { await p.goto(`${BASE}/`); await sleep(5000); };

(async () => {
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-dlr-'));
  const proc = await startServer(store);
  const browser = await chromium.launch();
  const mk = async (headers = {}) => { const ctx = await browser.newContext({ viewport: { width: 1440, height: 1100 }, extraHTTPHeaders: headers }); const page = await ctx.newPage(); const errs = []; page.on('pageerror', (e) => errs.push(String(e))); return { ctx, page, errs }; };
  try {
    // ---- 1. nothing published: the page says it is showing the embedded data
    const V = await mk({ 'x-forwarded-for': '198.51.100.81' });
    await home(V.page);
    check('baseline: the chip counts the dealers common to both systems', /^11 common dealers$/.test(await chip(V.page)), await chip(V.page));
    await openDiag(V.page);
    check('diagnostics: source is Embedded and no published version exists', (await diag(V.page, 'diag-source')) === 'Embedded' && /None/.test(await diag(V.page, 'diag-version')), `${await diag(V.page, 'diag-source')} | ${await diag(V.page, 'diag-version')}`);
    check('diagnostics: the fallback is explained, not silent', /Nothing has been published/.test(await diag(V.page, 'diag-fallback')), await diag(V.page, 'diag-fallback'));
    check('diagnostics: record and dealer counts come from the data', (await diag(V.page, 'diag-app-dealers')) === '11' && /^\d{2},\d{3}$/.test(await diag(V.page, 'diag-ds-records')) && (await diag(V.page, 'diag-common')) === '11' && (await diag(V.page, 'diag-missing-erp')) === '0', ['diag-app-dealers', 'diag-ds-records', 'diag-common', 'diag-missing-erp'].map((k) => k).join(','));
    check('diagnostics: the table reconciles with the KPI', /Reconciled: .* 11 common dealers/.test(await diag(V.page, 'diag-reconciled')), await diag(V.page, 'diag-reconciled'));
    const base = Number((await diag(V.page, 'diag-common')).replace(/,/g, ''));
    const dsOnly0 = Number((await diag(V.page, 'diag-ds-only')).replace(/,/g, ''));

    // ---- 2. the administrator publishes 11 new common dealers: 11 + 11
    const A = await mk({ 'x-forwarded-for': '203.0.113.90' });
    await A.page.goto(`${BASE}/admin`); await sleep(2000); await signIn(A.page);
    const s1 = await importFiles(A.page, ['DealerAppOrders-DEC.csv', 'Order Punched Report - Datasense - dec.csv']);
    check('December files (11 new dealers, some codes zero-padded in the Dealer App) are imported', /Import complete/.test(s1.done), s1.rows.join(' | '));
    await home(A.page);
    check('unpublished, the administrator sees 22 common dealers', /^22 common dealers$/.test(await chip(A.page)), await chip(A.page));
    await openDiag(A.page);
    check('and the diagnostics call that data Local (not yet published)', /Local/.test(await diag(A.page, 'diag-source')), await diag(A.page, 'diag-source'));
    check('the public viewer still sees 11 until it is published', /^11 common dealers$/.test(await chip(V.page)));
    check('December publishes', (await publish(A.page, 'December dealers')) !== null);
    await refocus(V.page); await home(V.page); await openDiag(V.page);
    check('the viewer now counts 22 common dealers, computed from the published data', /^22 common dealers$/.test(await chip(V.page)) && (await diag(V.page, 'diag-common')) === String(base + 11), `${await chip(V.page)} / ${await diag(V.page, 'diag-common')}`);
    check('diagnostics: source is the Vercel Blob (with the embedded months it did not replace)', /Vercel Blob/.test(await diag(V.page, 'diag-source')), await diag(V.page, 'diag-source'));
    const ver1 = await diag(V.page, 'diag-version');
    check('diagnostics: active version, last published and last fetched are real values', /^[\w-]{8,}/.test(ver1) && !/Never|None/.test(await diag(V.page, 'diag-published')) && !/Never/.test(await diag(V.page, 'diag-fetched')), `${ver1} | ${await diag(V.page, 'diag-published')} | ${await diag(V.page, 'diag-fetched')}`);
    check('diagnostics: matched 22, unmatched Dealer App 0, DataSense-only grew by none of the new dealers', (await diag(V.page, 'diag-app-only')) === '0' && Number((await diag(V.page, 'diag-ds-only')).replace(/,/g, '')) === dsOnly0 && (await diag(V.page, 'diag-app-dealers')) === '22', `${await diag(V.page, 'diag-app-only')} / ${await diag(V.page, 'diag-ds-only')} / ${await diag(V.page, 'diag-app-dealers')}`);
    check('the dealer table has a matched row for a zero-padded code (009100003 = 9100003)', await (async () => { await V.page.fill('[data-testid=data-diagnostics] input[placeholder^="Search dealers"]', 'Synthetic Dealer 9100003'); await sleep(500); const t = await V.page.locator('[data-testid=data-diagnostics]').innerText(); return /Synthetic Dealer 9100003/.test(t) && /Common/.test(t); })());

    // ---- 3. 8 more: 30
    const s2 = await importFiles(A.page, ['DealerAppOrders-JAN.csv', 'Order Punched Report - Datasense - jan.csv']);
    check('January files (8 more dealers) are imported', /Import complete/.test(s2.done));
    check('January publishes', (await publish(A.page, 'January dealers')) !== null);
    await refocus(V.page); await home(V.page); await openDiag(V.page);
    check('the viewer now counts 30 common dealers', /^30 common dealers$/.test(await chip(V.page)) && (await diag(V.page, 'diag-common')) === String(base + 19), `${await chip(V.page)} / ${await diag(V.page, 'diag-common')}`);
    check('the version moved', (await diag(V.page, 'diag-version')) !== ver1);
    // KPIs that follow the dates
    await V.page.click('[data-testid=range-label]'); await sleep(400);
    const dlg = V.page.locator('[role=dialog][aria-label="Choose reporting range"]');
    for (let i = 0; i < 8 && !(await dlg.locator('button[data-date="2026-12-03"]').count()); i++) { await dlg.locator('button[aria-label="Next month"]').click().catch(() => {}); await sleep(150); }
    await dlg.locator('button[data-date="2026-12-03"]').first().click(); await dlg.locator('button[data-date="2026-12-03"]').first().click(); await dlg.locator('button:has-text("Apply")').click(); await sleep(1500);
    await openDiag(V.page);
    const t = await V.page.locator('[data-testid=data-diagnostics]').innerText();
        check('with a single December day selected the set figures stay 30 while the activity figures follow the dates', (await diag(V.page, 'diag-common')) === '30' && /Common active dealers 11\b/.test(t) && /valid orders on both platforms 11\b/.test(t), t.replace(/\s+/g, ' ').match(/Common active dealers[^.;]{0,20}\d+|valid orders on both platforms[^.;]{0,20}\d+/g)?.join(' | '));
    check('and the page chip still says 30', /^30 common dealers$/.test(await chip(V.page)));
    await V.page.click('[data-testid=range-label]'); await sleep(300); await V.page.locator('[role=dialog] button:has-text("Reset")').click(); await sleep(800);

    // ---- 4. Refresh from Published Data
    await openDiag(V.page);
    await V.page.click('[data-testid=refresh-published]'); await sleep(8000);
    const note = await diag(V.page, 'refresh-note');
    check('the Refresh from Published Data button re-downloads the published datasets and reports it', /Refreshed from published version/.test(note), note);
    check('and the count is unchanged by it', /^30 common dealers$/.test(await chip(V.page)));

    // ---- 5. the service fails: a visible warning, never a silent fallback
    const W = await mk({ 'x-forwarded-for': '198.51.100.82' });
    await W.page.route('**/api/snapshot', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'server_error' }) }));
    await home(W.page);
    check('when the publishing service errors, a warning is shown on the page', /The latest published data could not be retrieved/.test(await text(W.page)) && /answered 500/.test(await text(W.page)), (await text(W.page)).split('\n').filter((l) => /could not be retrieved|answered/.test(l)).join(' | ').slice(0, 200));
    check('and the page says which data it is showing instead', /embedded in this page|saved in this browser/.test(await text(W.page)));
    await openDiag(W.page);
    check('diagnostics show the API error as the fallback reason', /answered 500/.test(await diag(W.page, 'diag-fallback')), await diag(W.page, 'diag-fallback'));
    check('while it is failing the page shows the embedded dealers (11), flagged by the warning', /^11 common dealers$/.test(await chip(W.page)));
    await W.page.unroute('**/api/snapshot');
    await W.page.click('[data-testid=warning-retry]'); await sleep(9000);
    check('"Try again" recovers: the warning goes and the published 30 appear', !(await text(W.page)).includes('The latest published data could not be retrieved') && /^30 common dealers$/.test(await chip(W.page)), await chip(W.page));
    // a dataset download fails
    const X = await mk({ 'x-forwarded-for': '198.51.100.83' });
    await X.page.route('**/api/dataset**', (r) => r.fulfill({ status: 500, body: 'boom' }));
    await home(X.page);
    check('when a published dataset cannot be downloaded, that is reported too, and nothing half-applied is shown', /could not be applied/.test(await text(X.page)) && /^11 common dealers$/.test(await chip(X.page)), (await text(X.page)).split('\n').filter((l) => /could not be/.test(l)).join(' | ').slice(0, 200));
    check('no page errors', [V, A, W, X].every((x) => x.errs.length === 0), [V, A, W, X].map((x) => x.errs.join('|')).join(' ; ').slice(0, 300));
  } catch (e) {
    check('e2e run completed', false, String((e && e.stack) || e));
  } finally {
    await browser.close();
    try { process.kill(-proc.pid); } catch (e) {}
    fs.rmSync(store, { recursive: true, force: true });
  }
  const ok = results.filter((r) => r.ok).length;
  console.log(`\n${ok}/${results.length} checks passed`);
  process.exit(ok === results.length ? 0 : 1);
})();

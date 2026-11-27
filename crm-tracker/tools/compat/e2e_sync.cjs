// Two-browser synchronisation end-to-end: one administrator imports and publishes once, every other session receives it by itself
// (a directory plays the Blob store; the data are synthetic files, never real CRM data).
//   npm run build:vercel && node tools/compat/make-dealer-fixtures.cjs && node tools/compat/e2e_sync.cjs
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../..');
const PORT = 4182;
const BASE = `http://localhost:${PORT}`;
const SECRET = 'correct horse battery staple';
const EMAIL = 'intern.kalika@herocycles.com';
const FX = path.join(__dirname, 'fixtures', 'dealers');
const USAGE = path.join(__dirname, 'fixtures', 'usage');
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
  await p.setInputFiles('input[type=file]', files.map((f) => (path.isAbsolute(f) ? f : path.join(FX, f)))); await sleep(2500);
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



const crypto = require('node:crypto');
const ROUTES = ['/', '/overview', '/dealer/orders', '/datasense/orders', '/datasense/complaints', '/datasense/employees', '/bizom/usage', '/compare/bizom-vs-sfa', '/issues', '/hero-smiles'];
const chip = async (p) => (await p.locator('.lp-chip.red').first().innerText().catch(() => '')).trim();
const diag = async (p, id) => (await p.locator(`[data-testid=${id}]`).first().innerText().catch(() => '')).trim();
const openDiag = async (p) => { const d = p.locator('[data-testid=data-diagnostics]'); if ((await d.count()) && (await d.getAttribute('open').catch(() => null)) === null) await d.locator('summary').click(); await sleep(400); };
const usageTotal = async (p) => { const m = /Orders recorded\s+([\d,]+)/i.exec(await text(p)); return m ? Number(m[1].replace(/,/g, '')) : null; };
const nav = async (p, label) => { await p.locator('nav[aria-label="Main navigation"] a', { hasText: label }).first().click(); await sleep(2500); };

/** what a session shows: the dataset version and record counts, and a hash of what every page shows (without the clocks) */
async function fingerprint(p, label) {
  const fp = { label };
  await p.goto(`${BASE}/`); await sleep(5000); await openDiag(p);
  fp.version = await diag(p, 'diag-version'); fp.source = await diag(p, 'diag-source');
  fp.appRecords = await diag(p, 'diag-app-records'); fp.dsRecords = await diag(p, 'diag-ds-records'); fp.common = await diag(p, 'diag-common'); fp.chip = await chip(p);
  fp.lastUpdated = await p.locator('[data-testid=last-updated]').first().getAttribute('title');
  fp.pages = {};
  for (const r of ROUTES) {
    await p.goto(BASE + r); await sleep(2800);
    const t = await p.evaluate(() => { const m = document.querySelector('main').cloneNode(true); m.querySelectorAll('[data-testid=data-diagnostics],[data-testid=unpublished-open]').forEach((e) => e.remove()); return m.innerText.replace(/\s+/g, ' '); });
    fp.pages[r] = crypto.createHash('sha1').update(t).digest('hex').slice(0, 10);
  }
  await p.goto(`${BASE}/datasense/employees`); await sleep(3000); fp.usage = await usageTotal(p);
  return fp;
}
const same = (a, b, keys = ['version', 'source', 'appRecords', 'dsRecords', 'common', 'chip', 'lastUpdated', 'usage']) => keys.every((k) => a[k] === b[k]) && JSON.stringify(a.pages) === JSON.stringify(b.pages);
const diffKeys = (a, b) => ['version', 'source', 'appRecords', 'dsRecords', 'common', 'chip', 'lastUpdated', 'usage'].filter((k) => a[k] !== b[k]).concat(ROUTES.filter((r) => a.pages[r] !== b.pages[r]));

(async () => {
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-sync-'));
  const proc = await startServer(store);
  const browser = await chromium.launch();
  const mk = async (headers = {}, storageState) => { const ctx = await browser.newContext({ viewport: { width: 1440, height: 1100 }, extraHTTPHeaders: headers, storageState }); const page = await ctx.newPage(); const errs = []; page.on('pageerror', (e) => errs.push(String(e))); page.on('console', (m) => { if (m.type() === 'error') errs.push('console: ' + m.text().slice(0, 160)); }); return { ctx, page, errs }; };
  try {
    // ---- Browser B is open (a viewer, no sign-in) before anything is published; Browser A is the administrator
    const B = await mk({ 'x-forwarded-for': '198.51.100.91' });
    await B.page.goto(`${BASE}/`); await sleep(5000);
    const b0 = await chip(B.page); const u0 = await (async () => { await nav(B.page, 'Usage Report'); return usageTotal(B.page); })();
    await nav(B.page, 'Dealer App vs DataSense SFA');
    check('Browser B starts on the embedded baseline (nothing published yet)', /^11 common dealers$/.test(b0) && u0 === 29679, `${b0}, usage ${u0}`);
    const A = await mk({ 'x-forwarded-for': '203.0.113.95' });
    await A.page.goto(`${BASE}/admin`); await sleep(2000); await signIn(A.page);

    // ---- unpublished imports stay separate from the centrally published data
    const s0 = await importFiles(A.page, ['DealerAppOrders-DEC.csv', 'Order Punched Report - Datasense - dec.csv', path.join(USAGE, 'App_Usage_Report_Nov.xlsx')]);
    check('A imports a Dealer App file, a DataSense file and a Usage Report', /Import complete/.test(s0.done), s0.rows.join(' | '));
    await A.page.goto(`${BASE}/`); await sleep(4500);
    check('A sees 22 common dealers (its own import) and a banner: not published, visible on this device only', /^22 common dealers$/.test(await chip(A.page)) && /not published yet/.test(await text(A.page)) && /visible on this device only/.test(await text(A.page)));
    await sleep(35000); // longer than one polling cycle of B
    check('B (and the server) are untouched by the unpublished import, even after a polling cycle', /^11 common dealers$/.test(await chip(B.page)));
    const stNone = await (await fetch(`${BASE}/api/snapshot?fresh=${Date.now()}`)).json();
    check('the central snapshot still has no version', stNone.version === null, JSON.stringify(stNone));

    // ---- publish once; "Published" appears only after the public snapshot confirms it
    const t0 = Date.now();
    const took = await publish(A.page, 'Dealer App, DataSense and Usage Report');
    check('A publishes and is told so only after the active reference was confirmed', took !== null, `${took} ms`);
    const st1 = await (await fetch(`${BASE}/api/snapshot?fresh=${Date.now()}`)).json();
    check('the public snapshot names the new version and carries all three datasets', !!st1.version && ['dealer_orders:2026-12', 'ds_orders:all', 'ds_usage:all'].every((id) => st1.version.datasets.some((d) => d.id === id)), st1.version?.versionId);
    check('and the banner on A is gone (nothing left unpublished)', !/not published yet/.test(await text(A.page)) || (await A.page.goto(`${BASE}/`), await sleep(3500), !/not published yet/.test(await text(A.page))));

    // ---- B receives it by itself: no reload, no click, no sign-in
    let seenAt = null;
    for (let i = 0; i < 100 && seenAt === null; i++) { if (/^22 common dealers$/.test(await chip(B.page))) seenAt = Date.now() - t0; else await sleep(1000); }
    if (seenAt === null) { await openDiag(B.page); console.log('DEBUG B:', await B.page.evaluate(() => document.visibilityState), (await text(B.page)).replace(/\s+/g, ' ').slice(0, 200), '| source:', await diag(B.page, 'diag-source'), '| version:', await diag(B.page, 'diag-version'), '| fetched:', await diag(B.page, 'diag-fetched'), '| fallback:', await diag(B.page, 'diag-fallback'), '| errs:', B.errs.join(' ; ')); }
    check('Browser B receives the update automatically within one polling cycle (30 s) of the publish', seenAt !== null && seenAt <= 45000, `${seenAt === null ? 'never' : Math.round(seenAt / 1000) + ' s after the publish started'}`);
    check('B was never reloaded or signed in', (await B.page.locator('#admin-email').count()) === 0);
    await nav(B.page, 'Usage Report');
    check('B shows the published Usage Report as well', (await usageTotal(B.page)) !== u0, `usage ${u0} -> ${await usageTotal(B.page)}`);

    // ---- an independent session with no local storage at all
    const C = await mk({ 'x-forwarded-for': '198.51.100.92' });
    const fa = await fingerprint(A.page, 'A');
    const fb = await fingerprint(B.page, 'B');
    const fc = await fingerprint(C.page, 'C (new session, empty storage)');
    check('C, a brand-new session, loads the published data (not the embedded baseline)', /Vercel Blob/.test(fc.source) && fc.chip === '22 common dealers', `${fc.source} | ${fc.chip}`);
    check('A, B and C show the identical dataset version, record counts and Last Updated', same(fa, fb, ['version', 'appRecords', 'dsRecords', 'common', 'chip', 'lastUpdated', 'usage']) && same(fb, fc, ['version', 'appRecords', 'dsRecords', 'common', 'chip', 'lastUpdated', 'usage']), JSON.stringify({ A: [fa.version, fa.appRecords, fa.dsRecords, fa.chip, fa.usage], B: [fb.version, fb.appRecords, fb.dsRecords, fb.chip, fb.usage], C: [fc.version, fc.appRecords, fc.dsRecords, fc.chip, fc.usage] }));
    check('every dashboard page (Overview, Dealer App, DataSense, comparison, Bizom, Issue Tracker, Hero Smiles, Usage) shows identical content in B and C', JSON.stringify(fb.pages) === JSON.stringify(fc.pages), diffKeys(fb, fc).join(', '));
    check('and in A as well', JSON.stringify(fa.pages) === JSON.stringify(fc.pages), diffKeys(fa, fc).join(', '));

    // ---- close and reopen: synchronisation continues
    const state = await B.ctx.storageState();
    await B.ctx.close();
    const D = await mk({ 'x-forwarded-for': '198.51.100.93' }, state);
    await D.page.goto(`${BASE}/`); await sleep(5000);
    check('B reopened later (same browser profile) still shows the published data', /^22 common dealers$/.test(await chip(D.page)));
    const t1 = Date.now();
    const s2 = await importFiles(A.page, ['DealerAppOrders-JAN.csv', 'Order Punched Report - Datasense - jan.csv']);
    check('A imports a second update', /Import complete/.test(s2.done));
    check('A publishes it', (await publish(A.page, 'January dealers')) !== null);
    let seen2 = null;
    for (let i = 0; i < 100 && seen2 === null; i++) { if (/^30 common dealers$/.test(await chip(D.page))) seen2 = Date.now() - t1; else await sleep(1000); }
    check('the reopened browser keeps synchronising: it gets the second update by itself', seen2 !== null, `${seen2 === null ? 'never' : Math.round(seen2 / 1000) + ' s'}`);
    const fd = await fingerprint(D.page, 'D');
    const fc2 = await fingerprint(C.page, 'C again');
    const fa2 = await fingerprint(A.page, 'A again');
    check('after the second publish A, C and the reopened browser again show the identical version and figures', same(fd, fc2) && same(fa2, fc2, ['version', 'appRecords', 'dsRecords', 'common', 'chip', 'lastUpdated', 'usage']), diffKeys(fd, fc2).join(', ') || JSON.stringify({ A: fa2.version, C: fc2.version, D: fd.version }));
    check('the published version moved', fd.version !== fc.version, `${fc.version} -> ${fd.version}`);
    check('no page errors', [A, C, D].every((x) => x.errs.length === 0), [A, C, D].map((x) => x.errs.join('|')).join(' ; ').slice(0, 300));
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

# Publishing: private Blob store, public read-only API

Administrators import files in **Data Import** (Replace / Merge / Skip, worksheet selection, validation: unchanged), check the dashboards, then
publish from **Data Management**. Everyone else sees the new data within about a minute, without signing in and without a redeploy.

```
 administrator's browser                       Vercel                               private Blob store
 ──────────────────────                       ────────                              ──────────────────
 import (IndexedDB) ──review──► POST /api/admin/stage (≤3.5 MB parts) ─────────────► staging/<upload>/<n>
                    └─publish─► POST /api/admin/publish ─ validate + sanitize ─────► datasets/<sha256>.json.gz   (immutable)
                                    (cookie + CSRF)       manifest ────────────────► versions/<id>/manifest.json (immutable)
                                                          compare-and-swap ────────► current.json                (the only mutable object)
 viewer's browser
 ────────────────
 every 60 s + on refocus ─► GET /api/snapshot (status, ETag)        ◄── reads current.json + manifest
                         └► GET /api/dataset?sha=…  (only datasets of the CURRENT version, streamed, never a Blob URL)
```

* **The store is private.** The server reaches it with Vercel's own OIDC token for the connected store (no read-write token exists or is configured anywhere), and every Blob read and write is made with `access: 'private'`. Viewers get data through the two read-only endpoints, which stream from the store.
* **Viewers keep working without the service**: the page embeds a sanitized snapshot, used until a publish succeeds and whenever the API is unreachable. Published datasets override embedded ones with the same id; the others stay.
* **First visit after this feature arrives:** whatever a browser already holds counts as published-clean, so a viewer receives updates. An administrator who imported files in an earlier build and has not published them should publish them *before* opening the new version, or the first sync replaces those datasets with the published copy.
* **An unpublished local import is never overwritten** by a sync (the check is repeated right before each dataset is written) (it is listed in Data Management with Publish / Discard). A viewer's own removal of a dataset counts as a pending change in the same way.

## What a publish does

1. The browser gzips each chosen dataset (no raw rows) and uploads it in parts (an upload id per dataset; a part is ≤ 3.5 MB, below the 4.5 MB request limit).
2. The server reassembles it, checks the checksum, unzips with a size cap, **validates** it (source known, id = source:scope, unique keys, required fields), **sanitizes** it with its own secret, and refuses it if any personal data is left. It never trusts what the browser sent.
3. It stores each dataset under its SHA-256 (identical content is stored once and shared between versions), computes inserted / updated / removed / unchanged against the version it replaces, writes the manifest, then **moves `current.json` last with a compare-and-swap** on its ETag.
4. A publish carries the version it was reviewed against. If anyone published in between the server answers `409` and changes nothing.

Rollback publishes an older version again as a **new** version (history is linear and never rewritten). Only versions that were really live (the current one and its ancestors) are listed or restorable: a publish that lost a race leaves no version behind. Data that a rollback replaced is no longer served: the dataset endpoint checks the current version on every request and is never cached for long (browsers revalidate, Vercel's CDN keeps a copy for a minute). Copies a viewer already downloaded stay in that viewer's browser until their next sync.

### What the sanitizer changes (checked on the real 18 datasets)

| What | Treatment |
|---|---|
| raw source rows | never published |
| Hero Smiles `key` / `entityKey` of *unverified* members contained the **full mobile number** (10 rows in 5 snapshots) | replaced by a one-way token (HMAC-SHA-256 with `CRM_PUBLISH_PEPPER`). Those rows are never joined to other data, so no figure changes. The masked display field (`91••••••3087`) is untouched |
| mobile numbers / e-mail addresses in free text (1 complaint description) | replaced by `[removed]`. Recognised: +91 / 91 / 0 prefixes, spaces, dots or hyphens between digits, numbers glued to words (`Ramesh-98…`) |
| fields named like contact details (`mobileNo`, `phoneNumber`, `contact…`, `…email…`) | always scrubbed, even a number typed into a numeric cell, whatever the name ends with |
| code fields (…Id, …Code, …Key, …No, …Number, …Ref, ticket) | left alone: they join datasets (unless the value holds an e-mail address) |
| **dealer and staff names** | **kept**: the dashboards rank and list them. Decide whether that is acceptable for a public page |

Other numeric cells are not scanned (an order value is not a phone number). The embedded fallback goes through the same sanitizer when it is built. **Note:** the repository's existing root `index.html` (the deployed file) still contains the unsanitized data.

## Security model

| Control | Where |
|---|---|
| One administrator: the fixed email `intern.kalika@herocycles.com` (a constant in `server/config.ts`, no setting, no list, no registration) **and** the existing `CRM_ADMIN_SECRET` as the password; both are compared in constant time, both must match, the answer is the same for a wrong email and a wrong password; nothing is stored, logged or returned | `server/auth.ts`, `server/handlers/login.ts` |
| The session cookie carries the administrator identity (`sub`) inside its signature; a validly signed cookie for any other identity is refused | `verifySessionToken` |
| Every `/api/admin/*` endpoint answers **every** HTTP method (GET, POST, PUT, PATCH, DELETE) through the same check: without the administrator's session it is `401` (`403` for a failed CSRF check), whatever the method; a deployment that is not configured answers `401` too | `requireAdmin`, `handlers/denied.ts` |
| The screens: everybody can open every dashboard and sees the *Data Import* and *Data Management* entries; for anyone but the administrator those pages show only a sign-in form (no file chooser, no version history). This is convenience only: the server decides | `src/state/AdminContext.tsx`, `ImportCentre.tsx`, `DataManagement.tsx` |
| Session: signed (HMAC-SHA-256, separate `CRM_SESSION_SECRET`), `HttpOnly; SameSite=Strict; Path=/api; Secure` (https), 8 h by default | `server/auth.ts` |
| Logout revokes the session id in the store, so a copied cookie stops working | `server/handlers/logout.ts` |
| State-changing calls need the cookie **and** `X-CRM-Admin: 1` **and** a same-origin request (`Origin`, `Sec-Fetch-Site`) | `assertSameOrigin` |
| Login throttle: each attempt is counted **before** the secret is checked, with a compare-and-swap on a counter in the store, so a parallel burst cannot out-run it; 5 attempts / 15 min per client address; if the counter cannot be stored the sign-in is refused; a short delay on a failure; 300 requests / min per session | `reserveLoginAttempt` |
| The Blob store is reached with Vercel's per-invocation OIDC token and `BLOB_STORE_ID`, passed explicitly on every call (no stored token, no fallback to `BLOB_READ_WRITE_TOKEN`); the test store is on a block list; Preview and Production use separate folders; every read and write is `access: 'private'` | `server/store-vercel.ts`, `server/config.ts`, `tests/config.test.ts`, `tests/store-vercel.test.ts` |
| Secrets exist only in server environment variables; the front-end bundle is checked for them in the end-to-end test | `tools/compat/e2e_publish.cjs` |
| Public endpoints return no store URLs, no credentials, nothing but sanitized datasets of the current version; an unauthenticated caller is not told which settings are missing (the names go to the server log) | `server/handlers/snapshot.ts`, `dataset.ts` |
| CSP, HSTS, frame and referrer headers | `vercel.json` |

**Limits to know.** Address-based throttling cannot stop a distributed attack: add a Vercel Firewall rate-limit rule for `/api/admin/login` (for example 10 per minute per IP) for a hard guarantee. There is a single administrator account and no per-person audit trail: the history records *when* and the note, not *who*. Dataset blobs are never deleted automatically (history and rollback depend on them); remove old ones in the Blob dashboard if storage matters.

## Setting it up on the existing Vercel project (`hero_crm_dashboard`), Preview only

**How it is wired.** The project keeps its Root Directory (the repository root). Everything that makes this feature build lives in four
files that exist **only on the feature branch** `claude/gallant-davinci-tblebe`; `main` has none of them, so Production keeps serving
the single `index.html` exactly as before:

| File (repository root) | Purpose |
|---|---|
| `vercel.json` | install / build / output commands (they take precedence over the dashboard fields), the nine functions' time limit, the single-page-app rewrite, security headers |
| `package.json` | marks the `api/` shims as ES modules and pins Node 22; it has no dependencies (nothing is installed at the root) |
| `api/**/*.ts` (9 files) | one-line shims that re-export the handlers in `crm-tracker/server/handlers/` (Vercel only finds functions in `api/` at the project root) |
| `index.html` (already there) | the deployed single file: the build reads it to make the sanitized embedded fallback |

**Vercel settings (Project → Settings).** Nothing in Build & Output has to be changed. For reference, what a Preview deployment of the branch uses:

| Setting | Value on the branch's Preview |
|---|---|
| Root Directory | unchanged (repository root) |
| Framework Preset | `Other` (`vercel.json` sets `"framework": null`) |
| Install Command | `cd crm-tracker && npm ci` |
| Build Command | `cd crm-tracker && npm run build:vercel` |
| Output Directory | `crm-tracker/dist` |
| Node.js Version | 22.x (the root `package.json` pins it; set Settings → General → Node.js Version to 22.x as well) |
| Production Branch | `main`, unchanged |

If a dashboard field shows an "Override" switch that is on, `vercel.json` still wins for the branch; the deployment's *Build Logs → Build Settings* summary shows what was used.

**The Blob store.** The store `hero-crm-dashboard-blob` is connected to the project for Production and Preview. Vercel created `BLOB_STORE_ID` and `BLOB_WEBHOOK_PUBLIC_KEY` for it. The code uses `BLOB_STORE_ID` and authenticates with the **OIDC token Vercel gives every function invocation** (Vercel's supported authentication for a connected store: nothing secret is stored, copied or rotated by hand). Requirements:
* Project → Settings → **Security** → *Secure backend access with OIDC federation* must be **enabled** (it is on by default for new projects). Without it the functions have no token and publishing stays "not set up".
* The store must be **Private** (it is: the code only ever reads and writes with `access: 'private'`; a test enforces it) and connected to the environments you test in.
* The separate test store `hero-crm-publish-preview` must **not** be used for the real dashboard. It is not: the code no longer reads any `CRM_PREVIEW_…` token. If `CRM_PREVIEW_STORE_ID` (or `CRM_BLOCKED_BLOB_STORE_IDS`) is still set, it acts only as a block list: if `BLOB_STORE_ID` ever pointed at that store, publishing would refuse to start. You can delete the old `CRM_PREVIEW_READ_WRITE_TOKEN`, `CRM_PREVIEW_STORE_ID` and `CRM_PREVIEW_WEBHOOK_PUBLIC_KEY` variables; nothing needs them any more.

**Production and Preview share this store, so each keeps its data in its own folder:** Production under `crm-tracker/production/`, Preview under `crm-tracker/preview/` (taken from Vercel's `VERCEL_ENV`; set `CRM_BLOB_PREFIX` only if you want something else). A publish test on a Preview therefore cannot touch what Production serves. Preview data can be deleted any time in the store browser (Storage → the store → delete the `crm-tracker/preview` folder).

**Environment variables (Settings → Environment Variables).** Add the three secrets for **Preview** first (optionally restricted to the branch `claude/gallant-davinci-tblebe`) and mark them *Sensitive*; add the same three to **Production** only when you decide to ship (below). They only take effect on the next deployment.

| Name | Environment | Value |
|---|---|---|
| `BLOB_STORE_ID` | Preview and Production (already created by connecting the store) | the connected store; nothing to type |
| `BLOB_WEBHOOK_PUBLIC_KEY` | (created, not used) | this feature has no Blob webhooks; leave it in place |
| `CRM_ADMIN_SECRET` | Preview (later Production) | the administrator password (used together with the one permitted email `intern.kalika@herocycles.com`), ≥ 16 characters (`openssl rand -base64 24`) |
| `CRM_SESSION_SECRET` | Preview (later Production) | ≥ 32 random characters (`openssl rand -base64 48`) |
| `CRM_PUBLISH_PEPPER` | Preview (later Production) | ≥ 32 random characters, different from the other two. **Never change it afterwards** (it keeps the anonymous tokens repeatable). Use a different value in Production than in Preview |
| `CRM_BLOB_PREFIX` | optional | default `crm-tracker/<VERCEL_ENV>` (see above) |
| `CRM_SESSION_HOURS` | optional | default 8 (1–72) |
| `CRM_BLOCKED_BLOB_STORE_IDS` | optional | comma-separated store ids this deployment must never use |

No `BLOB_READ_WRITE_TOKEN` is needed, and none is used even if one exists in the project: the server passes the SDK its OIDC token and `BLOB_STORE_ID` explicitly on every call, and with those the SDK ignores every other credential.

Production builds `main`, which does not contain this feature, so adding variables to Production now has no effect until this branch is merged.

**Preview deployment.**
1. Add the environment variables and the store, then push (or *Redeploy*) the branch. Vercel builds a Preview.
2. In the build log look for `snapshot "…" 18 datasets (17 embedded + the Usage Report, 29679 orders) … sanitized: 20 keys made anonymous, 1 values removed`. That line proves the build read the root `index.html`. The build finishes in about 1–2 minutes.
3. The Preview URL looks like `hero-crm-dashboard-git-claude-gallant-davinci-tblebe-<team>.vercel.app`.

**What to verify on the Preview** (replace `$P` with the Preview URL; if Vercel Authentication protects previews, open the URLs in a browser where you are logged in to Vercel, or use a protection-bypass token):

| Check | Expected |
|---|---|
| Deployment → Functions tab | ten functions: `/api/health`, `/api/snapshot`, `/api/dataset`, `/api/admin/session`, `/api/admin/versions`, `/api/admin/login`, `/api/admin/logout`, `/api/admin/stage`, `/api/admin/publish`, `/api/admin/rollback` |
| `GET $P/api/health` | `{"ok":true,"service":"crm-tracker-api","commit":"<first 7 characters of the deployed commit>","environment":"preview"}`: proves the functions are deployed and which commit answers (no configuration or secrets in it) |
| `GET $P/api/snapshot` | `{"configured":true,"version":null,"publishedAt":null}` with the secrets and the connected store in place (`"configured":false` before). A `500` here means the store could not be reached: check that OIDC federation is enabled and that the store is connected to Preview |
| `GET $P/api/admin/session` | `{"configured":true,"admin":false,"expiresAt":null}` (no email) |
| `GET $P/api/admin/versions` (no cookie) | `401` |
| `GET $P/api/dataset?sha=` + 64 zeros | `404` |
| `GET $P/api/admin/login` | `405` |
| `$P/`, `$P/overview`, `$P/datasense/employees`, `$P/admin` typed into the address bar | each loads the dashboard (single-page-app rewrite), no 404 |
| `$P/admin` and `$P/import` in a private window | a sign-in form with **Email** and **Password**; no file chooser, no version history; the menu entries stay visible |
| Sign in with another email and the right password; with `intern.kalika@herocycles.com` and a wrong password | both: "That email or password is not correct." |
| Sign in with `intern.kalika@herocycles.com` and the value of `CRM_ADMIN_SECRET` | "Signed in as the administrator"; Data Import and Data Management open |
| Sign out, press Back, reload `$P/import` | the sign-in form again |
| Browser console in a private window: `await fetch('/api/admin/publish',{method:'POST',headers:{'X-CRM-Admin':'1','Content-Type':'application/json'},body:'{}'}).then(r=>r.status)`; repeat with `/api/admin/versions` (GET), `/api/admin/rollback`, `/api/admin/stage?upload=a&part=0`, and with PUT/PATCH/DELETE | `401` every time |
| Response headers on any page | `Content-Security-Policy`, `Strict-Transport-Security`, `X-Frame-Options: DENY` |
| Sign in, import a Usage Report workbook, publish, open the Preview in a second browser | the second browser shows the new data within about a minute, without reloading |

**If something is off.** `configured:false` after adding the variables: redeploy (variables apply to new deployments only), check the names and the Preview scope, and read the `/api/admin/login` Runtime Log: it lists which variable is missing (names only). `BLOB_STORE_ID` missing means the store is not connected to that environment. A publish that fails with "Blob authentication is unavailable" means the function received no OIDC token: enable OIDC federation (Settings → Security) and redeploy. A function listed as missing or failing to start: open its *Runtime Logs*; the code logs only names and error classes, never secrets. Build fails reading `index.html`: the Output must be built from the repository root (the settings above), not from `crm-tracker`.

**What merging this branch would do.** `vercel.json` would then apply to Production too (Production would build `crm-tracker` instead of serving `index.html`). Do that only deliberately, with the Production variables and a Production store in place and after the Preview has been tested. Until then nothing about Production changes. To undo the whole setup, delete the four root files above from the branch.

**Alternative (not used here).** A project whose Root Directory is `crm-tracker` can use `crm-tracker/vercel.json` and `crm-tracker/api/` instead; it needs *Include source files outside of the Root Directory* turned on, and it changes Production's Root Directory, which would break a `main` that has no such folder.

Local rehearsal without Vercel: `npm run build:vercel`, then `CRM_STORE_DIR=.local-store CRM_ADMIN_SECRET=… CRM_SESSION_SECRET=… CRM_PUBLISH_PEPPER=… npm run dev:server` (a directory plays the Blob store).

## Verification in this repository

| Check | Command |
|---|---|
| unit / integration (importer, sanitizer, server, sync, deployment config, private-store usage, Blob credentials): 204 tests | `npm test` |
| server and root API shims valid for Node ESM (what Vercel runs) | `npm run typecheck:server` |
| browser end-to-end: wizard, review, publish, viewer refresh, history, rollback, concurrent publishes, fallback, login limits | `npm run build:vercel && node tools/compat/e2e_publish.cjs` |
| deployed page vs rebuilt page | `tools/compat/README.md` |

**Not verified here:** anything against a real Vercel deployment or a real Blob store (no credentials in this environment): the private-store calls (`put` with `ifMatch`, `get`, `list`, `head`) follow the SDK 2.8.2 types and are exercised only against the directory store, and the web-standard function signature (`export function GET/POST`) is the documented Vercel one but has not been run by Vercel's builder. The first preview deployment is the real test.


## Months, the calendar, Last Updated and the theme

**Months are never listed in the code.** Every month on every page comes from the dates inside the loaded data (`availableMonths`, the Dealer App vs DataSense windows in `metrics/landing.ts`), with the year, so November 2026 and November 2027 never meet. A file for any later month needs no code change: import it, publish it, and it appears in the trends, the calendar span and every figure.

* **A workbook may hold several months.** The Dealer App orders are stored one dataset per month (`dealer_orders:2026-11`). A file with more than one month becomes one row per month in the import wizard, each with its own Add / Replace / Skip (`ingest/split.ts`, `expandMonths`). Re-uploading the identical file is recognised month by month as a duplicate and skipped; replacing a month replaces its lines, so nothing is counted twice. The DataSense order and Usage Report sources keep merging by order key.
* **Dealer App vs DataSense SFA** shows every month the Dealer App has data for. A month's window ends where the Dealer App export of that month ends (or the month end when it reaches within two days of it), so a month's figures do not change when a later month arrives. The movement figures compare the previous month with the latest of the months in view. A month with no Dealer App orders is shown as "no data", never as zero.
* **One reporting control: the calendar** in the header (`DateRangePicker`). It offers only the days the data covers, has Apply and Reset, and its range feeds every page that has dated figures (Overall Summary, Orders, Complaints, Usage, Bizom, Bizom vs DataSense, Dealer App vs DataSense). Chart month bars narrow the range to that month. Pages without dated figures (Issue Tracker, Hero Smiles balances, the data tools) do not show it. The range lives in memory: it stays when you move between pages and is cleared by a full reload.
* **Last Updated** (header, every page) is the published version's own timestamp (`publishedAt` of the live version), shown as a day in Indian time. Before anything was ever published it is the build date of the data embedded in the page; with neither it says "Not available". It does not change when a page is opened or refreshed, nor when an administrator has an unpublished local import.
* **Theme.** Light is the default; the header switch stores `crm.theme` in `localStorage`. `public/theme-init.js` sets the class before the app loads (no flash; the single-file build inlines it, because the hosted CSP forbids inline scripts). Colours are CSS variables (`src/index.css`), so the dark theme only swaps values.

**Filters kept and removed.** Removed: the *Month* filters of Orders, Complaints, Bizom usage and Usage Report (the calendar does that job), the Month selectors of Dealer App vs DataSense and Bizom vs DataSense, the old *Reporting period* dropdown and its custom-date boxes, the date in Hero Smiles' "Change since 16 Nov" labels (now "Points movement" / "Change since previous snapshot"), and the "change periods" link of the Overall Summary. Kept: every business filter (status, zone, city, dealer, DB code, outlet, order size, model, wheel size, role, employee, account type, designation, report, user, category, priority, platform, target month of issues, ID check, balance).

**Checks:** `npx vitest run`, then `npm run build:vercel && node tools/compat/make-orders-fixtures.cjs && node tools/compat/e2e_dynamic.cjs` (November and December through the wizard, publish, viewer refresh, calendar, Last Updated, theme), `node tools/compat/e2e_publish.cjs` (publishing, sign-in, rollback) and `node tools/compat/ui_check.cjs` (every page in both themes).

## Common dealers, data diagnostics and the published-data warning

**Common dealers** are the dealers whose normalised ERP code is in BOTH systems: the Dealer App `Outlet_ERP_ID` and the `[code]` in the DataSense dealer name, each cleaned by `dealerKeyOf` (trim, upper-case, leading zeros removed, `.0` suffix removed). Names are never used to match (`metrics/dealerOverlap.ts`). The page's scope, charts, filters and tables all use this one set. Counted separately (and shown in *Data diagnostics*): unique Dealer App dealers, unique DataSense dealers, common dealers, Dealer App only, DataSense only, Dealer App outlets with a missing or invalid ERP ID, common dealers active in the selected dates, and dealers with a valid order on both platforms in the selected dates. The first six cover all the data; the last two follow the calendar range and the page filters. The detail table is built from the same sets as the figures, and the page says so when they reconcile.

**No silent fallback.** When the latest published data cannot be retrieved (the service errors, cannot be reached, answers something unreadable, a dataset will not download or fails its checksum) a warning appears at the top of every page with the reason and which data is showing instead, and *Try again* re-checks at once. Nothing half-applied is kept: a failed sync changes nothing and is retried. A host that has no API at all (the single HTML file, a static host) is not an error and shows no warning. Before this, a first sync that took longer than 1.5 seconds was dropped until the next check a minute later, and a failed download was swallowed; both are fixed.

**Data diagnostics** (expandable, bottom of Dealer App vs DataSense SFA): current data source per dataset (*Vercel Blob* = from the published version, *Embedded* = the data inside the page, *Local* = an unpublished import in this browser), active published version, last published and last fetched time, Dealer App and DataSense record counts, unique dealers, matched and unmatched dealers, missing ERP IDs, same-name-different-code candidates, any fallback reason or API error, the dealer reconciliation table, and the **Refresh from Published Data** button (downloads every published dataset again; an unpublished local import is never overwritten).

`npx vite-node --mode vercel scripts/reconcile-dealers.ts https://<site> table.csv` reads the latest PUBLISHED version of a site (public endpoints, no login) and prints the same reconciliation, with the version id, for a spreadsheet check.

Preview and Production read different folders (`crm-tracker/preview/` and `crm-tracker/production/`) of the same Blob store. Data published from one is not visible to the other: if a deployment shows the embedded data, diagnostics say "Nothing has been published for this environment yet".

## Synchronisation guarantees (one publish reaches everyone)

The published data lives only in the private Blob store, in the folder of the environment that published it (`crm-tracker/production/` for the production URL). `current.json` in that folder is the one active reference; every viewer reads it through the public `/api/snapshot` and downloads the datasets it names through `/api/dataset`. Nothing a viewer needs is kept only in an administrator's browser.

* **"Published" is only reported after the store confirms it.** Before the active reference moves, every dataset of the new version must exist in the store. After it moves, the server reads the reference back and the version chain; if the store does not report the new version as active the request fails with `publish_unverified` and the previous version stays active. The browser then reads the PUBLIC snapshot (a unique address each time, so no edge cache can answer) until it names the new version and lists every dataset sent; only then does Data Management say "Published". Otherwise it says what the public snapshot showed, and that other users will not see the update.
* **Viewers check every 30 seconds** while the dashboard is open (and when the tab is shown again, the window gains focus or the network returns) and refresh by themselves when a newer version exists. Nothing to clear, import or sign in to. `/api/snapshot` is cached by the CDN for 5 seconds at most; datasets are addressed by their checksum, so a cached dataset can never be a stale one.
* **Unpublished imports stay separate.** An import lives in the importing browser only. The administrator sees a banner on every page ("N imported datasets are not published yet ... visible on this device only") until they are published; nobody else is affected by them.
* **The embedded baseline never shadows a published dataset.** When a newer embedded snapshot replaces a few datasets in a browser, the browser forgets that it had applied the published copy of them and downloads it again.
* **Failures are loud.** A service error, a failed or corrupt download, or an unreachable service shows a warning with the reason on every page, and the next check retries.

**Environments.** The production URL reads `crm-tracker/production/`; a Preview reads `crm-tracker/preview/`. Data published from a Preview is not on the production URL. To publish for everyone, sign in at the production URL (the three server variables and the Blob connection must exist for **Production**) and publish there.

**Backup and copy tools** (never delete or overwrite; need `vercel env pull .env.local` for `BLOB_STORE_ID` and a short-lived `VERCEL_OIDC_TOKEN`):

```bash
npx vite-node scripts/blob-tools.ts status crm-tracker/production
npx vite-node scripts/blob-tools.ts backup crm-tracker/production ./backup-production
npx vite-node scripts/blob-tools.ts copy crm-tracker/preview crm-tracker/production          # dry run
npx vite-node scripts/blob-tools.ts copy crm-tracker/preview crm-tracker/production --apply  # only when production has no published version yet
```

**Checks:** `node tools/compat/e2e_sync.cjs` (browsers A, B and a session with empty storage; a second update after closing and reopening).

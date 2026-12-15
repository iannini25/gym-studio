# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this repo is

A phased gym/studio membership management app: an Express + TypeScript REST API (`api/`), a React 19 + Vite SPA (`ui/`), and NeDB file storage (`database/`). It is built in roadmap phases, and phase ordering matters more than feature richness.

**Direction (decided 2026-12-14):** The app is becoming a **vendor-operated multi-tenant SaaS**.
- Each studio business is a tenant with one or more locations, and every tenant sees only its own data.
- All tenants share one PostgreSQL database, accessed through loosely coupled repository ports.
- Each tenant gets a set number of staff seats.
- Sales can create unlimited, expiring demo tenants.

The earlier self-hosted, licensed model is retired. Today's code is still single-studio NeDB; the migration is Phase 6 milestones 6.0–6.6.

Before starting new feature work, read these in order:
1. `PROGRESS.md`: current phase status, decisions made, known gaps, and **"Next session: start here"**. Update it at the end of a working session.
2. `product requirement/07_iterative_implementation_roadmap.md`: the authoritative phase sequence (Phase 6 milestone table in §8).
3. The PRD for the active phase. For Phase 6 that is `product requirement/08_saas_platform_multitenancy.md`. Then read `docs/solution-architecture.md` §5.1 (repository ports), §7.4 (tenancy and RLS), §7.5 (collection mapping), and §21 (migration path).

`.github/copilot-instructions.md` holds the same agent rules in longer form.

## Commands

Run these from the repo root. Each package has its own `node_modules`, so run `npm install` in `api/` and `ui/` separately.

| Purpose | Command |
| --- | --- |
| Build API + UI | `npm run build` |
| Build one side | `npm run build:api` / `npm run build:ui` |
| Lint UI (oxlint) | `npm run lint --prefix ui` |
| API tests + 100% coverage gate (what CI runs) | `npm run test:coverage` (report: `api/coverage/index.html`) |
| API tests without coverage (faster) | `npm test` |
| One test file / watch mode | `npm test --prefix api -- test/unit/membership.test.ts` / `npm run test:watch --prefix api` |
| Type-check the tests | `npm run typecheck:test --prefix api` |
| API dev (tsx watch, port 5000) | `npm run dev:api` |
| UI dev (Vite, port 5173) | `npm run dev:ui` |
| Run built API | `npm run start:api` |
| License keygen / sign (retired model; removed in milestone 6.6) | `npm --prefix api run license:keygen` / `npm --prefix api run license:sign` |

**Validation = build + UI lint + test type-check + `npm run test:coverage`.** Run all four locally before pushing; CI runs them too (Node 24, Ubuntu).

### CI pipeline (`.github/workflows/`)

The workflows run in this order:

| Workflow | Runs when | What it does |
| --- | --- | --- |
| **Build** (`build.yml`) | Every push to any branch | Compiles the API, the UI, and the API tests, and lints the UI. Errors and lint findings appear as annotations; the summary shows each step's result. |
| **PR unit tests** (`pr-unit-tests.yml`) | Every pull request into `main`, and each new commit pushed to it | Runs the full API suite with the 100% coverage gate. Branch protection on `main` should require its check, `tests / Unit tests`, before merging. |
| **Main unit tests** (`main-unit-tests.yml`) | After Build passes for a push to `main` (a merge) | Runs the same suite on that commit. If Build failed, this run fails without testing, so the next stage stays off. |
| **Smoke and regression** (`smoke-regression.yml`) | After Main unit tests passes | Smoke tests, then regression tests. **Both are placeholders until those suites are written**; replace the placeholder steps there. |

`unit-tests.yml` is the shared test job both unit-test workflows call. Its summary page shows the totals, known defects, results by file, each failed test with its error, and the coverage table (written by `api/scripts/ci-summary.mjs`). Failing tests are also annotated, and the results and coverage report are uploaded as the `api-test-results` artifact. Every workflow can also be started by hand (`workflow_dispatch`), except the PR one.

### Test coverage rule (mandatory)

**API code must stay at 100% coverage: lines, statements, functions, and branches.** `npm run test:coverage` fails below 100% (thresholds in `api/.c8rc.json`), and so does CI. This applies to every change, including bug fixes and refactors.
- **Tests ship in the same change as the code.** New or changed behavior is not done until its tests pass and coverage is still 100%. Run `npm run test:coverage` before calling work done; open `api/coverage/index.html` to find uncovered lines.
- **Never lower a threshold, and never add a file to the `exclude` list in `api/.c8rc.json`.** The only exclusions are `src/types.ts` (no runtime code) and the retired license code that milestone 6.6 deletes.
- **`/* c8 ignore next */` (or `start`/`stop`) only for code no test can reach,** such as a defensive fallback behind middleware that guarantees the value, a local-development default that tests must override, or a transpiler-generated branch. Put a one-line comment right above it saying why it is unreachable. Never use it to skip code that is merely hard to test: inject the failure instead. There are 9 today (8 `next` and one `start`/`stop` pair; list them with `grep -rn "c8 ignore" api/src`).
- **Cover every outcome of a route:** success, each validation error, each authorization failure, 404s, and the `catch` path (inject a datastore failure, see below).
- **Known bugs:** if a test exposes a bug outside the change's scope, record it as `it.fails('KNOWN DEFECT: …')` and in `PROGRESS.md`, and don't assert the wrong behavior as correct.
- **The UI is not under the gate yet.** The next work item adds UI test tooling (Vitest + jsdom + Testing Library) and brings `ui/src` to 100%. Once that lands, the same rule applies to the UI. Until then, keep UI changes minimal and note them in `PROGRESS.md` as needing tests.

### How the API tests work

There are two kinds, both run by the same Vitest command, with their coverage merged by c8:
- **`test/integration/` (black-box):** each file starts the real API as a child process (`node --import tsx src/server.ts`) on a free port against its own temp `DATA_DIR`, and talks HTTP only. These tests never import from `src/`. They are the **parity baseline for 6.1–6.3** and must keep passing unchanged while persistence is replaced. Put any behavior reachable over HTTP here.
- **`test/unit/` (in-process):** these import `src/` directly. They hold pure-logic tests (for example `membership.test.ts`) and tests that need internals. `test/helpers/in-process.ts` starts `src/server.ts` inside the worker and exposes the live datastores, so a test can:
  - inject a failure with `failWhen(db.membersDb, 'findOneAsync', predicate)` or `failNthCall(...)`,
  - insert states no API can create,
  - run the lifecycle timer with `runLifecycleTick()`.

  A worker can import `server.ts` only once, so use one in-process server per file. In milestone 6.1, datastore spies become failing repository adapters.

Helpers and rules:
- `test/helpers/setup.ts` runs first in every worker: it points `DATA_DIR` at a throwaway directory and clears API env vars. **Tests must never touch `database/data/`.** Importing anything from `src/` opens the datastores, so a test must never set `DATA_DIR` to a real path.
- `test/helpers/server.ts` strips API env vars, sets `DOTENV_CONFIG_PATH` to a missing file so `api/.env` never leaks in, bootstraps the admin `admin@suite.test`, and stops the API gracefully (needed for coverage).
- `test/helpers/client.ts` keeps the session cookie and sends `X-CSRF-Token` on mutations, like the SPA. Pass `{ csrf: false }` or a string to test CSRF failures.
- `test/helpers/fixtures.ts` builds data through the API: `enrollMember`, `activeMember` (enroll + offline-payment activation), `createStaff`, and `setLicense` (the dev-only unsigned license, used for caps, entitlements, and the restricted-admin drill).
- Tests inside a file run in order and share one server; files run in parallel. Create the data you need rather than relying on seeded members, whose dates go stale. Seeded classes, assets, and tickets are fine to use.
- Always run Vitest through the npm scripts (`api/scripts/vitest.mjs`). On Windows, a bare `npx vitest` started from a lowercase drive letter (`c:\…`, common in VS Code terminals) fails every file with "Vitest failed to find the runner". The launcher also gives each run one temp root, which it deletes after all workers exit.

For a one-off manual smoke test, start the API the same way: set `DATA_DIR=<temp dir>`, `PORT=5150`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD` (12+ chars), then use curl. Authenticated mutations need the session cookie plus the `X-CSRF-Token` header returned by `/api/auth/login` or `/api/auth/me`.

The API reads `api/.env` (see `api/.env.example`). On an empty database, `ADMIN_EMAIL`/`ADMIN_PASSWORD` bootstrap the first admin. Other env vars: `UI_ORIGINS` (CORS allowlist, credentials enabled), `STUDIO_ID`, `NODE_ENV`, `LICENSE_PUBLIC_KEY`, `APP_VERSION`.

## Architecture: current vs. target

- **The runtime database is NeDB today** (`@seald-io/nedb`), one `.db` file per collection, single studio, with no tenant model. Route handlers and services import datastores from `db.ts` directly. `docs/solution-architecture.md` is the **target** design (multi-tenant PostgreSQL behind repository ports) and is now the active migration target. `database/schema.sql` and the README's MongoDB mention are stale.
- **Migration rules (Phase 6):**
  - Follow the milestone order: 6.0 tests → 6.1 ports → 6.2 PostgreSQL → 6.3 tenancy → 6.4 platform console and seats → 6.5 demo tenants → 6.6 ops and retirement.
  - Code written from 6.1 onward accesses data **only through repository ports**. No driver, NeDB, or SQL imports outside `infrastructure/persistence/<adapter>/`.
  - Tenant-owned repository methods take a `TenantContext` first.
  - The tenant comes from the server session or the URL slug, never from the request body.
  - Every tenant-scoped endpoint needs a cross-tenant isolation test (from 6.3).
- `api/src/db.ts` is the source of truth for collections, unique indexes, seeding, and reset until 6.1 moves this behind the NeDB adapter. To add a collection, add its datastore and indexes there. If the collection holds member data, also handle it in seed reset (`routes/seed.ts`), member deletion, and the admin export (`routes/support.ts`). After 6.3, it must also go into tenant export, tenant deletion, and the isolation suite.
- Seed data lives in `database/seeds/*.json`. `database/data/*.db` is generated runtime state: never treat it as seed data and never commit it.

### API (`api/src`)
- `server.ts` mounts each router under `/api/<name>`. Route paths are relative to the mount point. On startup it also runs `processMembershipLifecycle()`, then repeats it every 60s to reconcile scheduled pauses, tier changes, and cancellations (`membership.ts` → `reconcileMemberLifecycle`).
- ESM with `NodeNext` resolution: relative imports **must** use `.js` extensions.
- Response envelope everywhere: `{ success: true, data }` or `{ success: false, error }`.
- `auth.ts` is the security core:
  - Login uses scrypt password hashes. Sessions are opaque tokens stored by hash in HttpOnly cookies.
  - `requireAuth` enforces CSRF on every non-GET request.
  - `requireRoles(...)` checks the four roles: `admin`, `staff`, `franchise-owner`, `member`.
  - `canAccessMember` limits members to their own record.
- **License gating is wired into `requireAuth`** (retired model: replaced by plan entitlements and tenant suspension in 6.4, removed in 6.6). Until then: in production, when the license is expired or missing, admin writes are denied. `canRunWithoutActiveLicense` exempts logout, license renewal, access verify, check-in, and `/api/facility/*`. Per-feature checks use `requireLicenseFeature(...)`. Member caps go through `reserveMemberCapacity()`, a serialized reservation that must be released. All of this lives in `license.ts`, with Ed25519 offline verification and fail-closed behavior. An unsigned `PUT /api/license` is allowed outside production only.
- `api/src/types.ts` (backend) and `ui/src/types/index.ts` (frontend) mirror each other. When an API contract changes, update both, and update the matching service methods.

### UI (`ui/src`)
- `App.tsx` owns global state (session user, members, studio) and orchestration. It routes to `components/admin/AdminDashboard` or `components/member/MemberPortal` based on role.
- All network access goes through `services/apiService.ts`. It sends cookies, attaches the CSRF token on mutations, and unwraps the envelope. The base URL is `VITE_API_URL`, else `http://localhost:5000/api` in dev or same-origin `/api` in prod. `services/storageService.ts` is the only place localStorage is touched. Member PII and writes must not fall back to localStorage. Don't put fetch or localStorage calls in components.
- `branding/BrandingProvider.tsx` applies the admin-configured name, logo, color, theme, font, and currency to the whole UI. Branding comes from public `GET /api/branding` and is stored in `config.db`, which survives demo resets. Changing currency changes formatting only and never converts prices.

### Deployment (`deployment/`)
Single-host Docker Compose reference: an API image plus an nginx UI image that proxies `/api`. The Node scripts are `install.mjs` (first-run), `backup.mjs`, `update.mjs`, and `images.mjs` (signed air-gapped bundles), plus `api/scripts/data-maintenance.mjs`, which does hash-verified NeDB backup and restore. The runbook is `docs/phase6-customer-deployment.md`.

All of this belongs to the **retired self-hosted model**. Don't extend it; 6.6 replaces it with vendor hosting (containers plus PostgreSQL) and removes the customer installer, air-gapped bundles, and NeDB scripts. Docker has not been available in past implementation environments, so the Compose flows are unverified, and milestone 6.2 needs Docker or a `DATABASE_URL` for PostgreSQL.

## Scope rules

- **Payments are deferred to Phase 7**, including billing tenants for plans and seats (manual platform-admin changes until then). Don't add card or bank collection, tokenization, recurring billing, proration, refunds, dunning, or wallet-pass sync. Activation and renewal record a staff confirmation that payment was collected outside the app. Lifecycle features (pause, plan change, cancel, retention) only create records.
- Implement the minimum slice of the active phase only. The active phase is **Phase 6, re-scoped to SaaS multi-tenancy**: one milestone at a time, starting with 6.0. Check `PROGRESS.md`. Don't add Phase 3–5 depth (roadmap §8.1 backlog) until Phase 6 is done, so new features are built tenant-aware.
- A studio can only see its own data. Never add a query, job, export, or endpoint that can return another tenant's records. Platform users (`platform-admin`, `platform-sales`) see tenant metadata only, never member data. Demo reset or seed operations may only ever touch demo tenants.
- Full-stack features change the API and the UI in the same change, with types kept in sync.
- Every change ships with its tests and keeps API coverage at 100% on all four metrics (see "Test coverage rule" above). A change that lowers coverage is not done.
- Don't present unverified work as done. `PROGRESS.md` records what was actually verified and what was not.

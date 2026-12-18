# Project Progress Tracker

Update this file at the end of every working session. A new session should read it first.

Roadmap source: [product requirement/07_iterative_implementation_roadmap.md](./product%20requirement/07_iterative_implementation_roadmap.md)

Stack: React/TS SPA (`ui/`), Express/TS API (`api/`), PostgreSQL behind repository ports (milestones 6.1–6.2; `DATABASE_URL`). Build with `npm run build:api` and `npm run build:ui`. Lint with `npm run lint --prefix ui`. Test with `npm run test:coverage` (Vitest; API integration, unit, and repository contract tests in `api/test/`, 100% coverage gate; the API tests need PostgreSQL: Docker, or `TEST_DATABASE_URL`) and `npm run typecheck:test --prefix api`. CI pipeline: `.github/workflows/` (see "CI pipeline" in `CLAUDE.md`).

Last updated: 2026-12-18 (milestone 6.3 step (a): tenants table, foreign keys, per-tenant lifecycle job)

## Next session: start here

1. Continue **6.3 (multi-tenancy)** with step **(b) row-level security**, beginning with the git workflow in `CLAUDE.md`. The five steps and the decisions they follow are in [solution architecture §21](./docs/solution-architecture.md) item 4 and "Decisions made" below. Step (b): `ENABLE`/`FORCE ROW LEVEL SECURITY` with a policy on `app.tenant_id` on every tenant-owned table (not `tenants`, a platform table, and not `deployment_settings`); a migration-created `NOLOGIN` role without table ownership or `BYPASSRLS` that every pooled connection switches to with `SET ROLE` (role names are cluster-wide: create it idempotently, since test schemas share one database); `SET LOCAL app.tenant_id` at the start of each unit of work (the adapter keeps the transaction in `AsyncLocalStorage`), and a short transaction or per-query setting for queries outside one; tests that query under another `app.tenant_id` and see nothing. Read Pillar 8 Epic 8.1 and architecture §7.4 first.
2. 100% coverage (API and UI) must hold throughout. Failure tests spy on the live repositories (`server.repos`); because the PostgreSQL unit of work passes the same repository objects, spies also catch calls made inside transactions. States the ports cannot express are set with `server.sql(...)` (records are in each table's `data` JSONB column).
3. **The integration tests (`api/test/integration/`) are the 6.0 parity baseline.** After 6.2 they pass on PostgreSQL with one intended change: the diagnostics test expects `storage: "PostgreSQL"`. Do not edit tests to fit a refactor; if a test has to change, the behavior changed.
4. Open known defects (item 9 under "Known gaps") are good small follow-ups, each through its own PR. The slow UI tests (see the 2026-12-18 verification) are worth fixing first: they time out more often under load.

The milestone table is in [roadmap §8](./product%20requirement/07_iterative_implementation_roadmap.md). The target design is in [Pillar 8 v2.0.0](./product%20requirement/08_saas_platform_multitenancy.md) and [solution architecture §5.1, §7.4, §7.5, §21](./docs/solution-architecture.md). 6.2 is done (2026-12-18). The API and its tests need PostgreSQL: Docker, or `DATABASE_URL` / `TEST_DATABASE_URL`. As of 2026-12-14 the development machine has Docker Desktop 29.10 (WSL2 backend, Compose v5.8), Node 24.5, npm 11.10, Git 2.53, and GitHub CLI 2.106. A throwaway `postgres:17` container started and ran queries, including enabling RLS on a table. No project Compose file for PostgreSQL exists yet.

## Decisions made

### 2026-12-18: Multi-tenancy choices (milestone 6.3)
- **Unprefixed public endpoints stay as default-tenant aliases.** Public endpoints move under `/api/public/t/{slug}/…`, and the UI uses those. Today's unprefixed ones (`GET /api/branding`, `/api/studio`, `/api/classes`, `/api/facility/*`, `/api/enrollments/plans` and `/waiver`, `POST /api/enrollments`, `POST /api/auth/login`) keep working for the default tenant, so the 6.0 integration suite passes unchanged. They are removed with `/api/seed/reset` in 6.5.
- **Row-level security uses `SET ROLE` with one `DATABASE_URL`.** Migrations create a `NOLOGIN` role that owns no tables and lacks `BYPASSRLS`; every pooled connection switches to it. RLS then applies in tests, CI, `npm start`, and the Docker stack without new credentials, even when the URL is a superuser. A dedicated login role for vendor hosting can follow in 6.6.
- **`/` redirects to the default tenant** (`/t/studio`, configurable) once the UI lives at `/t/{slug}`, until the platform console exists.
- **The default tenant** (id `00000000-0000-4000-8000-000000000001`) has slug `studio` and name `Default studio`. It holds the pre-tenancy data; startup creates it in a new database, and migration 2 creates it for an existing one.

### 2026-12-15: Git workflow
- Every change starts from the latest `main` (`git switch main && git fetch --prune origin && git pull --ff-only`), is made on a feature branch, and lands through a pull request with auto-merge turned on (`gh pr merge --auto --merge`). Rule in `CLAUDE.md` ("Git workflow").
- `main` is protected (set 2026-12-14): pull requests need **Build and lint** and **tests / Unit tests** to pass, the branch must be up to date, the rules apply to admins, and force-pushes and deletion are blocked. Repository auto-merge was enabled for this workflow.

### 2026-12-14: CI pipeline
- Separate workflows, in sequence: **Build** (compile + UI lint) on every push to any branch → **Main unit tests** after Build passes on `main` → **Smoke and regression** after those pass (placeholders until the suites exist). **PR unit tests** runs on pull requests into `main` and must pass before merging.
- Test results and coverage must be visible on each run's summary page.

### 2026-12-14: 100% test coverage
- All implemented features must have 100% test coverage on lines, statements, functions, and branches, and every future change must keep it (rule in `CLAUDE.md`, "Test coverage rule").
- Order: the API first, then the UI. Both are done and enforced in CI (UI on 2026-12-15).
- Only the retired license code (removed in 6.6) and `src/types.ts` are excluded. Genuinely unreachable code may use a `c8 ignore` comment with a stated reason.

### 2026-12-14: SaaS pivot (supersedes the self-hosted/licensed model)
- **Commercial model:** The vendor operates a multi-tenant SaaS. Each studio business is a **tenant** (a customer). The self-hosted model (offline signed license files, customer installer, air-gapped bundles, customer-run updates) is **retired**. Its code is removed in milestone 6.6.
- **Tenant = a studio business with one or more locations.** The tenant is the data-isolation boundary. Locations share the tenant's members, staff, branding, and catalog.
- **Data store:** One shared **PostgreSQL** database for all tenants. Every tenant-owned row has `tenant_id`, enforced by tenant-aware repositories and PostgreSQL row-level security, and proven by a cross-tenant isolation test suite.
- **Loose coupling of persistence is a hard requirement:** Business logic depends only on repository interfaces (ports). Driver, SQL, and migration code lives only in adapters. A shared repository contract suite runs on every adapter (PostgreSQL plus in-memory), so moving to another database technology means writing a new adapter.
- **Seats:** Active staff-side tenant users (`admin`, `staff`, `franchise-owner`) consume seats. Members do not. Plan limits (seats, locations, active members, features) replace license SKUs and caps.
- **Sales demos:** `platform-sales` users can create unlimited demo tenants from seed templates. Demos expire (default 14 days) and are purged automatically, and can be reset. The global `/api/seed/reset` goes away.
- **A studio can see only its own data.** Platform users manage tenant metadata only and cannot read member data.
- **Suspension replaces license expiry:** It restricts tenant admin writes only. Member access, check-in, and facility safety keep working.
- Recommended defaults for open items (path-based `/t/{slug}` addressing, demos on the production platform, one account per tenant, no platform support access yet, and others) are listed in Pillar 8 §9. Implementation may proceed on them; record any change here.

### Earlier decisions (still valid unless superseded above)

- All payment processing is deferred to a distinct final phase after productization: no payment tokenization, processor charges, automated recurring billing, proration, processor-backed dunning, wallet payment-pass synchronization, retail payment settlement, or family/corporate billing is implemented before then.
- Until contract terms are captured, cancellation takes effect after the recorded membership end date and access remains available through that date.
- Membership pause, scheduled plan changes, cancellation requests, and retention offers are lifecycle records only; the app does not collect payment data or process charges/refunds.
- Authentication is database-driven (scrypt passwords, HttpOnly cookie sessions, CSRF token). There is no external identity provider. This stays in the SaaS model, with separate tenant and platform accounts.
- Tenant roles: admin, staff, franchise-owner, member. Platform roles (new in 6.4): platform-admin, platform-sales.
- Cap reductions grandfather existing records and deny operations that add usage after the cap is reached. Originally a license rule, this now applies to plan seat, location, and member limits.

## Phase status

| Phase | Scope | Status |
|-------|-------|--------|
| 0 | Foundations, data model, infra-agnostic baseline | Not formally tracked; basic API/UI/DB exist |
| 1 | Members enrollment and digital membership | Done, except payment (deferred) |
| Branding (Epic 8.4 subset) | Admin-configurable name, logo, currency, primary color, theme, and font family | Done (commit `9113ce9`; theme/font added 2026-10-13) |
| 2 | Membership lifecycle (non-payment scope) | Done: scheduled pause/resume, renewal-date plan changes, end-of-term cancellation, exit reasons, retention offers, and lifecycle metrics. Billing-dependent behavior deferred to Phase 7 |
| 3 | Studio offerings, scheduling and retail | **First slice only:** booking, waitlist, and capacity promotion on *seeded* classes. No API to create or edit classes or offerings, no schedule templates, instructors, zone locking, recovery booking, or PT credits. Depth is in the roadmap §8.1 backlog |
| 4 | Facility maintenance and IoT | **First slice only:** read-only seeded asset list and a maintenance ticket workflow. No asset create/edit, preventive maintenance schedules, escalation, hygiene logs, or turnstile integration. Depth is in the roadmap §8.1 backlog |
| 5 | Cross-gym network and perks | **First slice only:** static `partnerGyms`, `merchantPerks`, and `loyaltySummary` JSON on the studio record (admin-edited, display-only). No reciprocity rules, roaming checks, usage or points ledger, referrals, or redemption. Depth is in the roadmap §8.1 backlog |
| 6 | **SaaS platform, multi-tenancy & demo tenants** (re-scoped 2026-12-14) | **6.0 done** (2026-12-14): API integration suite and CI, green in GitHub Actions. **6.1 done** (2026-12-15): repository ports, `TenantContext` with one default tenant, a unit-of-work port, and the NeDB adapter; the 6.0 suite passes unchanged. **6.2 done** (2026-12-18): the in-memory and PostgreSQL adapters pass the shared repository contract suite, PostgreSQL is the runtime store (local runs and the Docker stack included), NeDB is retired, and every multi-record write runs in a unit of work (no manual compensations remain); the 6.0 suite passes on PostgreSQL. **6.3 in progress**: step (a) of five done (2026-12-18): tenants are stored, every tenant-owned table references them, and the lifecycle job runs per tenant. 6.4–6.6 not started. Milestones 6.0–6.6 are in the roadmap §8. The earlier self-hosted Phase 6 work (installer, offline license, air-gapped bundles, NeDB backup/update helpers) is **superseded**. Its useful behaviors carry forward (caps → plan limits, license-expiry restriction → tenant suspension, export, diagnostics, and branding → per tenant) and the rest is removed in 6.6 |
| 7 | Payment processing and automated billing (final phase) | Deferred. Now also covers platform subscription billing of tenants. Provider selection, credentials, and PCI/compliance readiness are not yet defined |

## Done

- Phase 1: enrollment wizard, waiver/PAR-Q, contract hash evidence, duplicate review, rotating QR access pass and staff verify, class booking, offline-payment confirmation, staff account management, member directory.
- Phase 2 (non-payment lifecycle): validated 14–90 day pauses with a 90-day annual cap, three-day in-app resume reminder, and scheduled resume; tier-correct upgrades/downgrades applied after the current term; cancellable plan changes; end-of-term cancellation with structured reasons; retention pause/downgrade offers; lifecycle history; background state reconciliation; and admin pause/retention/cancellation metrics.
- Phase 3 (initial rollout): class waitlist registration, automatic waitlist promotion on cancellations, and UI affordances for full-class enrollment.
- Phase 4 (initial rollout): facility asset registry, maintenance ticket triage, and operations dashboard summary for asset health and outage tracking.
- Phase 5 (initial rollout): cross-gym partner network, loyalty passport data, and local merchant-perk marketplace surfaced in the studio detail experience.
- Former Phase 6, self-hosted productization (**superseded 2026-12-14**, kept here as a historical record; removal is scheduled for milestone 6.6): single-host Docker Compose API/UI images with a prompted first-run installer and initial-admin bootstrap; Ed25519 offline-signed license generation/import and local signature verification; expired/unlicensed admin write restrictions with explicit access/check-in/facility/renewal exceptions; API feature checks for class booking, branding changes, and network-data edits; serialized member-cap reservations for new enrollment, seed-reset cap validation, and a studio-cap check before studio insertion; admin license status banner; hash-verified NeDB backup/restore and semantic-version image rebuild/rollback helpers; admin data export and sanitized runtime diagnostics; automated host-scheduled off-host backup helper with checksum revalidation and retention; signed Ed25519 offline image bundle export/import and no-build air-gapped installation mode; and a deployment runbook documenting limits and setup.
- Branding: public `GET /api/branding`, admin-only validated `PUT /api/branding`, Branding panel on the admin dashboard, UI-wide name/logo/color/currency formatting, currency-aware contract text, neutral sample branding defaults in API/UI/seed data, and saved dark/light theme plus font-family selection.
- Orientation scheduling: members can submit one preferred date/time request at a time, view request history, and cancel pending requests; admin/staff can review, confirm, or decline requests. This is manual confirmation only—no calendar booking or outbound messaging is connected.

## Known gaps and next steps

1. **Phase 6 (SaaS) work, in order:**
   - **6.0** Test harness and CI. **Done** 2026-12-14.
   - **6.1** Repository ports. **Done** 2026-12-15. Only the NeDB adapter imports the driver.
   - **6.2** PostgreSQL adapter and contract suite. **Done** 2026-12-18: the in-memory adapter and contract suite, the PostgreSQL adapter and migrations, the runtime switch (NeDB retired), and class booking, cancellation, and waitlist writes in units of work.
   - **6.3** Multi-tenancy and isolation suite. **In progress:** (a) tenants table, foreign keys, and per-tenant jobs done 2026-12-18; (b) row-level security, (c) locations and the studio split, (d) tenant resolution over HTTP, (e) the isolation suite remain. HTTP requests still act for the default tenant.
   - **6.4** Platform console, onboarding, plans and seats, suspension.
   - **6.5** Demo tenant factory.
   - **6.6** SaaS operations, and removal of license, installer, and air-gapped code.
2. **Open platform-owner decisions** (Pillar 8 §9): seat counts per plan, hosting provider and region, demo windows, legal prerequisites (DPA, terms, privacy policy) before the first paying tenant holds real member data.
3. **Test coverage:** API and UI code are at 100% lines, statements, functions, and branches, enforced by `npm run test:coverage` and CI. Excluded: type-only files and the retired API license files that 6.6 deletes. There are 8 `c8 ignore` sites in the API and 9 `v8 ignore` sites in the UI, each for unreachable code with its reason. Supertest is not used: API integration tests run the API out of process, and API unit tests call the in-process server over HTTP.
4. **Superseded and no longer pursued:** Helm/Terraform for customers, customer clean-room install, customer rollback drill, air-gapped validation, license LTS policy. The Docker Compose images remain unverified (Docker is now installed, but the retired images were not built).
5. **Phase 3–5 depth** is in the roadmap §8.1 backlog, after Phase 6, built tenant-aware.
6. Phase 7 payment work: processor selection and tokenization, recurring charges, proration, smart payment dunning/retries, payment reconciliation, wallet-pass synchronization, and payment/settlement-dependent retail, network, family, and corporate workflows.
7. Wallet pass issuance remains unimplemented; the current access pass is a 30-second, single-use in-app QR. Apple/Google wallet implementation needs platform signing credentials and decisions about rotating barcodes, revocation, and offline access. Freeze-end reminders are displayed in-app; outbound email/SMS and the day-1/day-7/day-30 welcome journey need a selected delivery provider, credentials, and consent policy. Orientation requests are collected and manually confirmed in-app, but automated calendar booking and trainer-intro scheduling are not implemented. Government-ID/selfie verification and legal review of the waiver remain open; KYC and waiver approval require external provider/legal decisions.
8. Currency changes formatting only and does not convert prices. Generic fallback branding affects new/default installations and seed resets; it does not overwrite branding or studio records already persisted in a database. Branding becomes per tenant in 6.3.
9. **Known defects found by the test suite** (recorded as `it.fails`; not fixed, because the tests record current behavior):
   - (`api/test/integration/classes.test.ts`) A member who leaves a class waitlist cannot rejoin it (409 "already on the waitlist"), and leaving twice returns 200 instead of 404. Cause: waitlist rows keep their unique `waitlistKey` after they are cancelled or promoted, and `POST`/`DELETE /api/classes/:id/waitlist` look the key up without checking `status`. A promoted member whose booking is later cancelled is affected the same way.
   - (`api/test/unit/data-setup.test.ts`) **Demo reset empties the facility module.** `resetDemoData()` seeds the facility assets and tickets through `seedDefaultData()`, then deletes them, so after `POST /api/seed/reset` there are no assets or tickets.
   - Not recorded as tests (minor, or only under Express 5): a disallowed CORS origin gets a 500 instead of a plain response without CORS headers. Under Express 5, which leaves `req.body` undefined when there is no body, `POST /api/members/:id/check-in` (`req.body.activity`) and `PUT /api/members/:id` (`Object.keys(updates)`) would throw and answer 500. Fix these as part of the Express 5 upgrade.
   - (`ui/test/admin-forms.test.tsx`) **The member editor's duration presets land a day early across daylight saving in US time zones.** `MemberModal.handleDurationPreset` parses the start date as UTC midnight and adds months in local time: in `America/New_York`, "+3 Months" from 2027-01-15 gives 2027-04-14. CI runs in UTC and never saw it.
   - (`ui/test/admin-dashboard.test.tsx`) **Mis-encoded separator in the member directory:** the phone/ID separator renders as `â€¢` instead of `•` (`AdminDashboard.tsx`).
10. **Dependency audit (pre-existing, not fixed):** `npm audit` in `api/` reports `body-parser` (high, via Express 4), `qs` (moderate), and `mongodb` (critical). `mongodb` is listed in `api/package.json` but nothing in `api/src` imports it, so it can likely be removed. Express 5 is the architecture's target.

## Scope note (2026-12-18, milestone 6.3 step (a): tenants)

- **Ports:** `TenantRecord` (`id`, `slug`, `name`, `status`, `createdAt`) and `TenantRepository` (`list`, `findById`, `insert`), a platform repository: no `TenantContext`, metadata only. `TenantStatus` (`active`, `suspended`, `offboarding`, `deleted`) and the default tenant's slug and name are in `tenancy.ts`; `systemContext(process, tenantId)` takes the tenant a job runs for.
- **PostgreSQL:** migration 2 creates `tenants` (JSONB record with generated `id uuid` and unique `slug`), inserts a tenant for every tenant id the existing rows use (the default tenant becomes `studio` / `Default studio`; any other becomes `tenant-<hex>`), then adds a foreign key from all 13 tenant-owned tables to `tenants`. A write for a tenant that does not exist now fails.
- **In-memory adapter:** a tenants table (unique id and slug, rolled back with a failed unit of work), and a tenant's tables refuse writes while the tenant does not exist, matching the foreign key.
- **Startup** (`data-setup.ts`) creates the default tenant when it is missing; when another API process created it at the same moment, its failed insert is accepted.
- **Lifecycle job** (`membershipLifecycle.ts`) runs once per tenant with that tenant's context. A tenant that fails is logged (`… for tenant <id>`) and the others continue; a failure to list the tenants is still logged by `server.ts`.
- **Not changed:** HTTP requests still act for the default tenant; no API or UI change. Locations moved to step (c) because nothing reads them before the HTTP work.
- **Tests:** contract suite creates its two tenants first and adds four tenant tests (round trip and copies; unique id and slug; writes refused for a missing tenant and allowed once it exists; a tenant created in a failed unit of work is undone with its records). PostgreSQL: upgrading a version 1 database with rows for two tenants. Data setup: the default tenant is created, accepted when created concurrently, and a failure stops startup. New in-process file `tenant-jobs.test.ts`: the lifecycle job reconciles members in two tenants, and keeps going when one tenant fails. The integration suite is unchanged.

## Verification (2026-12-18, milestone 6.3 step (a))

- `npm run test:coverage` (API, launcher-started PostgreSQL): 21 files, 505 passed + 3 expected failures, **100% statements, branches, functions, and lines**. `api/test/integration/` unchanged. `npm run build` and the API test type-check pass; the UI is unchanged.
- Without the in-memory adapter's missing-tenant check, 2 contract tests failed on it; without migration 2's foreign keys, 3 PostgreSQL tests failed (both contract tests and the upgrade test). Both were restored.
- **CI failure, fixed in the same PR:** the first CI run failed with `out of shared memory` (raise `max_locks_per_transaction`) in the tests' schema cleanup, not in the API: `DROP SCHEMA … CASCADE` locks every object in a schema, the foreign keys added objects, and `postgres.test.ts` dropped all its schemas in one statement while other files dropped theirs. Locally the launcher's `max_connections=300` makes the lock table three times larger, so it passed. `dropSchemas` (`test/helpers/database.ts`) now drops one schema per statement, and `postgres.test.ts` uses it. Against a PostgreSQL with `max_locks_per_transaction=32` (half the default, 100 connections), the old cleanup failed the same way every time and the new one passed with 100% coverage.
- Not run: `npm start` and the Docker stack against an existing version 1 database (the upgrade path is covered by the PostgreSQL test above).

## Scope note (2026-12-18, milestone 6.2 closed: class writes in units of work)

- **`routes/classes.ts`:** booking (duplicate check, booking insert, spot reservation), cancellation (claim, spot release, booking delete) together with the waitlist promotion it triggers, joining a waitlist (checks, position, insert), and leaving one (cancel, renumber) each run in one unit of work. The manual compensations are gone: a refused step (class full, capacity already restored, not found) throws a `Refusal` inside the work, which rolls back its writes, and the route answers with the refusal's status and message. Status codes and messages are unchanged.
- **Promotion** reserves the freed spot before booking the next member, and leaves the member waiting when the reservation fails (before, the booking was inserted even if the reservation failed). Its own capacity lookup is gone; the guarded `reserveSpot` decides.
- **Observable differences** (none covered by the 6.0 suite): two simultaneous bookings of one class by the same member now get 200 + 409 instead of possibly 200 + 500 (the check runs inside the serialized unit of work); two members joining a waitlist at once get different positions; if the promotion fails, the cancellation fails with it (500, booking and spot kept) instead of committing the cancellation and answering 500. Class writes now queue behind the tenant's other units of work.
- **Port:** `ClassBookingRepository.releaseCancellation` removed (no caller: the transaction undoes a claim). The contract suite's claim test no longer releases; a new contract test proves a failed unit of work undoes a claim, a freed spot, and a deleted booking.
- **Tests:** the booking test that asserted the compensation log lines became one asserting no compensating writes happen (`releaseSpot`/`delete` are never called) and the data is unchanged. New: a promotion failure keeps the cancelled booking, the spot, and the waitlist; a failed renumbering keeps the leaving member on the waitlist; the "spot already gone" promotion test now makes `reserveSpot` refuse. The integration suite is unchanged.

## Verification (2026-12-18, milestone 6.2 closed)

- `npm run test:coverage` (API, launcher-started PostgreSQL): 20 files, 491 passed + 3 expected failures, **100% statements, branches, functions, and lines**. `api/test/integration/` unchanged. `npm run build`, UI lint (exit 0, known warnings), and both test type-checks pass.
- With the class routes temporarily running their work outside a unit of work, 6 tests in `failures.test.ts` failed (every booking, cancellation, promotion, and waitlist rollback test); the route was restored.
- UI (unchanged by this PR): `npm run test:coverage --prefix ui` timed out 5–7 different tests per run on this machine (5 s Vitest limit) while a separate Docker stack was running; with `--maxWorkers=2` only the two known slow tests (`admin-dashboard` "searches by name…", `enrollment-wizard` "enrolls an adult end to end") timed out, and both files pass when run alone. CI is the reference for this PR's UI run.

## Scope note (2026-12-16, milestone 6.2 step (c): PostgreSQL runtime, NeDB retired)

- **Runtime:** `server.ts` creates the PostgreSQL adapter from `DATABASE_URL` (required; startup fails with a clear message without it) and `DATABASE_SCHEMA` (default `public`). The health check reports `PostgreSQL database` and diagnostics `storage: PostgreSQL`.
- **Adapter changes found by running the whole suite on PostgreSQL:**
  - Failure injection did not reach code inside units of work (the transaction got separate repository objects). The repositories now find the current transaction through `AsyncLocalStorage`, and a unit of work passes the same repository objects; a stray `repositories()` call inside the work now joins the transaction instead of waiting for it on another connection. A unit of work started inside another is rejected (it would wait for itself); the in-memory adapter rejects it too, and the contract suite tests it.
  - The per-tenant advisory lock was database-wide, so every test server's units of work (all on the default tenant) queued behind each other and tests timed out. The key now includes the schema.
- **Enrollment:** the compensating deletes inside the enrollment's unit of work were removed; the transaction undoes the writes, and on PostgreSQL those deletes would run in an aborted transaction after a database error. The capacity reservation is still released on failure.
- **Removed:** the NeDB adapter, `@seald-io/nedb`, `DATA_DIR`, `nedb.test.ts` and the NeDB-only unit tests, `database/schema.sql`, and the tracked `database/data/.gitkeep`. Leftover local `database/data/**/*.db` files are untouched and still git-ignored. The retired self-hosted scripts (`api/scripts/data-maintenance.mjs`, `deployment/`) were left for 6.6; they have nothing to back up now.
- **Local runs:** `npm start` uses `DATABASE_URL` when set, otherwise starts `postgres:17-alpine` as container `gym-studio-postgres` (port 55432, volume `gym-studio-postgres`), with one schema per seed profile; `-reset` drops that schema; the container is stopped when the runner stops. `compose.local.yaml` adds a `db` service (volume `gym-studio-<profile>_pgdata`) and the API waits for it. A Docker stack started before this change keeps its old NeDB volume (`gym-studio-<profile>_data`), which the new stack does not use.
- **Tests:** every API a test starts gets a throwaway schema in `TEST_DATABASE_URL` (in-process: per file, chosen in `test/helpers/setup.ts`; integration: per server), dropped afterwards; a developer's `DATABASE_URL` never reaches a test. `server.stores` became `server.sql(...)`. `data-setup.test.ts` runs on the in-memory adapter. The contract suite lost its rollback/multi-tenant flags (every adapter must do both). New: an integration test that the API refuses to start without `DATABASE_URL`, a contract test for nested units of work, and PostgreSQL tests for transaction joining and the license import time. The only changed assertion in the 6.0 suite is diagnostics `storage: "PostgreSQL"`.
- Seed log lines no longer say "document store".

## Verification (2026-12-16, milestone 6.2 step (c))

- `npm run test:coverage` (API, launcher-started PostgreSQL): 20 files, 487 passed + 3 expected failures, **100% statements, branches, functions, and lines**, in about 22 s; no test schema or container left behind. Also run against a PostgreSQL with the default 100-connection limit (as in CI). `npm run build`, UI lint (no errors), and both test type-checks pass.
- UI suite (UI unchanged): under `npm run test:coverage` on this machine, two slow tests (`admin-dashboard` "searches by name…", `enrollment-wizard` "enrolls an adult end to end") intermittently exceed Vitest's 5 s timeout when all files run in parallel; each takes about 2–2.5 s alone and both pass when run alone. CI passed them on the previous PR. Worth a small follow-up (a longer timeout for those two tests).
- `npm start -- -reset` (local mode, no `DATABASE_URL`): the runner started `gym-studio-postgres`, dropped schema `dev`, and the API bootstrapped the admin and seeded 7 members and 3 classes; sign-in, the member list (no `_id`), and the UI answered. A restart without `-reset` reused the stopped container and logged "Loaded existing database: 7 members". The container and volume were removed afterwards.
- Docker stack: `compose.local.yaml` built and started as a separate project (port 8081, separate image tags, so an existing stack was not touched); the API waited for `db`, seeded, and answered sign-in and the member list through the UI's nginx. The project, its volume, and the images were removed afterwards.

## Scope note (2026-12-16, milestone 6.2 step (b): PostgreSQL adapter)

- **PostgreSQL adapter** (`api/src/infrastructure/persistence/postgres/index.ts`, driver `pg` 8): implements every port. Multi-tenant: every tenant-owned table leads with `tenant_id uuid` and every query filters by the context's tenant. Each record is stored whole as JSONB (`data`), and the key columns (`id`, `booking_key`, `waitlist_key`, `email`, `tag_code`, `member_id`, ...) are generated from it, so keys and per-tenant unique constraints are real database constraints. `insertMany` is one statement. `reserveSpot`, `releaseSpot`, `claimCancellation`, and `consume` are single guarded `UPDATE`s. A unit of work is a transaction on one pooled connection, serialized per tenant with `pg_advisory_xact_lock`. Connections are named `gym-studio-api:<schema>`, and an idle connection that drops is logged instead of ending the process.
- **Migrations** (`api/src/infrastructure/persistence/postgres/migrations.ts`): versioned SQL in a TypeScript module, so they ship in `dist/` and the image without a copy step. `init()` creates the schema if needed and applies the pending migrations in one transaction under an advisory lock, recorded in `schema_migrations`. Migration 1 creates the 13 tables (§7.5 names).
- **Port:** `Persistence.close()` (releases connections; a no-op on NeDB and in-memory), and `init()` is documented as safe to run again. The contract suite closes each store after its test and checks that a second `init()` keeps data.
- **Not changed:** the runtime still uses NeDB; nothing outside the tests creates the PostgreSQL adapter. No Compose service yet (moved to step (c), with the runtime switch).
- **Tests and CI:** `api/test/contract/postgres.test.ts` runs the contract suite on PostgreSQL (one schema per store, dropped after the file) plus adapter tests: no password in the reported location, schema-name validation, migrations recorded once, concurrent starts, a failed migration applying nothing, a non-UUID tenant id rejected, and recovery from a terminated connection. `api/scripts/vitest.mjs` starts `postgres:17-alpine` in Docker when `TEST_DATABASE_URL` is unset; `unit-tests.yml` adds a PostgreSQL service container and sets the variable.
- **Known limits:** database errors (for example a unique violation) reach callers as driver errors, as NeDB's did, and several routes return `err.message` in 500 responses (pre-existing; "safe API errors" is in the architecture's gap list). Translating unique violations into a port-level error is a possible follow-up.

## Verification (2026-12-16, milestone 6.2 step (b))

- `npm run test:coverage` (API, with the launcher's Docker PostgreSQL): 21 files, 525 passed + 3 expected failures, **100% statements, branches, functions, and lines**, including both new PostgreSQL files. No test container was left running afterwards. `npm run build`, UI lint (the known warnings), and both test type-checks pass; the UI is unchanged.
- Contract suite: 44 tests on in-memory, 39 on NeDB, 44 on PostgreSQL, plus 7 PostgreSQL adapter tests. Six deliberate bugs in the PostgreSQL adapter (an unguarded `reserveSpot`, a reusable pass, no unit-of-work lock, commit instead of rollback on failure, a lookup ignoring the tenant, a merge that replaces) each failed at least one test; the adapter was restored after each.
- **Parity check, not kept in the code:** with `server.ts` temporarily registering the PostgreSQL adapter (one schema per test file), the unchanged integration suite gave 214 passed + 2 expected failures out of 217; the one failure was the diagnostics test expecting `storage: "NeDB"` (it reported `"PostgreSQL"`). `server.ts` was restored.
- Not run: CI's service container (runs on this PR), `npm start`, and the Docker stack (unchanged).

## Scope note (2026-12-16, milestone 6.2 step (a): in-memory adapter and contract suite)

- **In-memory adapter** (`api/src/infrastructure/persistence/memory/index.ts`): implements every port in process memory. It holds any number of tenants (one set of tables per tenant), copies records in and out, enforces the same unique keys as the NeDB indexes (per tenant), makes `insertMany` all or nothing, and gives units of work real rollback through an undo journal. Units of work for one tenant run one at a time; different tenants do not wait for each other. The repositories passed to a unit of work refuse any other tenant. Nothing in the runtime uses it yet: `server.ts` still registers NeDB.
- **Repository contract suite** (`api/test/contract/repository-contract.ts`: 43 tests on the in-memory adapter, 38 on NeDB, which skips the rollback and isolation groups and instead runs one refusal test): every port method, through the ports only, using the demo seed for whole-record round trips. It covers copies, unique keys, all-or-nothing batches, replace-not-merge on save, the concurrency guarantees (no overselling or overfilling a class, one booking and one waitlist entry per member and class, one cancellation claim, one pass consumption, one access-pass key), unit-of-work ordering and failure, and two flagged groups: rollback (in-memory) and tenant isolation (in-memory; NeDB is instead checked to refuse other tenants). `memory.test.ts` and `nedb.test.ts` run it.
- **Ports** (`persistence.ts`): the doc comments now state the guarantees the suite tests and that both adapters already met: records are copies, list order is unspecified unless stated, `insertMany` is all or nothing, which inserts reject a taken id or key, `save`/`update` do nothing when the record is missing, and a unit of work's repositories serve only its tenant. No signature changed and no runtime behavior changed.
- `persistence.test.ts` dropped its two unit-of-work tests, which the contract suite now runs on both adapters; it keeps the NeDB-specific checks.

## Verification (2026-12-16, milestone 6.2 step (a))

- `npm run test:coverage`: API 20 files, 472 passed + 3 expected failures, **100% statements, branches, functions, and lines**, including the in-memory adapter. UI 10 files, 183 passed + 2 expected failures (unchanged). `npm run build`, UI lint (the known warnings), and both test type-checks pass.
- The contract suite passes on both adapters (81 tests). To check that it detects broken adapters, seven deliberate bugs were put into the in-memory adapter one at a time (overselling, no rollback, no unique check, tenants sharing tables, no copying, a partial `insertMany`, a double cancellation claim); each made at least one contract test fail. The adapter was restored after each.
- **Parity check, not kept in the code:** with `server.ts` temporarily registering the in-memory adapter, the unchanged integration suite gave 214 passed + 2 expected failures out of 217. The one failure was the diagnostics test expecting `storage: "NeDB"` (it reported `"In-memory"`, as it should). `server.ts` was then restored.

## Scope note (2026-12-15, milestone 6.1: repository ports)

- **Ports** (`api/src/application/persistence.ts`): record types for what only the API stores (`UserAccount`, `SessionRecord`, `ClassBooking`, `AccessPassRecord`, `EnrollmentRecord`), one repository interface per collection (14, including `TenantSettingsRepository` for branding and the access-pass key, and a deployment-wide `LicenseRepository` for the retired license, removed in 6.6), the `UnitOfWork` and `Persistence` interfaces, and the registry (`setPersistence`, `getPersistence`, `repositories()`, `unitOfWork()`). Repositories express the operations the code needs (`reserveSpot`, `claimCancellation`, `consume`, `findPending`, ...), not generic queries, and each states its guarantee.
- **Tenant context** (`api/src/application/tenancy.ts`): `TenantContext` (`tenantId`, optional `locationId`, `actor`), `DEFAULT_TENANT_ID`, and context builders. Every tenant-owned repository method takes it first. Routes get it from `tenantContext(req)` (`auth.ts`); the lifecycle job and startup use `systemContext(...)`.
- **NeDB adapter** (`api/src/infrastructure/persistence/nedb/index.ts`): the only importer of the driver. It refuses any tenant but the default one, keeps NeDB's `_id` out of records in both directions, and owns the indexes. Its unit of work serializes units of work and cannot roll back.
- **Units of work** are used for orientation-request writes (replacing that route's private write lock), the enrollment's account + member + enrollment write, member deletion, the demo reset, and the startup seed. Their compensating steps stay, because NeDB cannot roll back.
- `db.ts` is gone: startup, the admin bootstrap, seeding, and the demo reset moved to `api/src/application/data-setup.ts`, through the ports. `server.ts` is the composition root. Removing the `db.ts` ↔ `auth.ts` import cycle also removed one `c8 ignore` (a tsx dynamic-import branch).
- Tests: the integration suite is unchanged. The unit tests moved from NeDB datastores to the repositories: `failures.test.ts` and `internals.test.ts` inject failures by making a repository method fail; `db.test.ts` became `data-setup.test.ts`, with its own adapter. New `persistence.test.ts` covers the registry, tenant contexts, the adapter's tenant guard, `_id` handling, the license store, and unit-of-work ordering. New cases: the admin bootstrap refuses an email held by a non-admin account, and a failed enrollment releases the unit of work.
- **Observable differences** (none is covered by the 6.0 suite, and none was relied on by the UI):
  - API responses no longer include NeDB's internal `_id` field on members, classes, studio, tickets, assets, waitlist entries, orientation requests, and export records. A client-sent `_id` is ignored instead of failing the write.
  - `GET /api/classes?category=` with a non-string value (an array or object from the query parser) is now compared as text instead of being passed into the NeDB query (checked against NeDB directly). A one-element array (`?category[]=HIIT`) matched nothing before and now matches that category; longer arrays still match nothing; an object (`?category[$ne]=HIIT`) acted as a query operator before and now matches nothing.
  - The startup log for an existing database names the data directory instead of `members.db`.
  - Enrollment, member deletion, demo reset, and orientation writes now wait for each other in one queue instead of only orientation writes being serialized.
  - The shared `MaintenanceTicket.eta` type now admits `null` (API and UI), which is what the API already stored.

## Verification (2026-12-15, milestone 6.1)

- `npm test -- test/integration` before changing any test: 12 files, 215 passed + 2 expected failures, with `git status` showing `api/test/` untouched. This is the milestone's parity check.
- `npm run test:coverage`: API 18 files, 393 passed + 3 expected failures, **100% statements, branches, functions, and lines**, including `src/application/` and the adapter. UI 10 files, 183 passed + 2 expected failures, 100%.
- `npm run build`, UI lint (exit 0, the known warnings), and both test type-checks pass.
- No module outside `api/src/infrastructure/persistence/nedb/` imports NeDB; only `server.ts` (the composition root) imports the adapter.
- Compiled-server smoke test (`node dist/server.js`, temp `DATA_DIR`, `SEED_PROFILE=dev`): the admin bootstrapped, 7 members and 3 classes seeded, sign-in, the member list (no `_id`), diagnostics (`storage: NeDB`), a CSRF-protected `POST /api/seed/reset`, and sign-out worked; a restart loaded the existing data. `npm start` and the Docker stack were not run; the Dockerfile's layout still resolves the seeds folder from the new module location.

## Scope note (2026-12-15, one-command local run)

- `npm start` (`scripts/run.mjs`; wrappers `run.cmd`, `run.sh`) runs the API (tsx watch) and UI (Vite) together with the **dev** seed. `-demo` uses the demo seed, `-docker` runs both in Docker (`compose.local.yaml`, UI on 8080 with nginx proxying `/api`), and `-reset` deletes that profile's data first. The runner installs missing dependencies, refuses busy ports, prints a banner once the API and UI respond, and stops both when either exits. With no `ADMIN_EMAIL`/`ADMIN_PASSWORD` in the shell or `api/.env`, it bootstraps `admin@studio.test` / `local-admin-password`.
- Seeds moved to `database/seeds/demo/` (unchanged content) and a new `database/seeds/dev/` (7 members, one per lifecycle state, `*@dev.test`; a trimmed studio). `SEED_PROFILE` (`dev`|`demo`, default `demo`) selects the folder in `db.ts` (`getSeedProfile()`); an unknown value stops startup. Resets use the same profile.
- Each profile keeps its own data: `database/data/<profile>/` locally, volume `gym-studio-<profile>_data` in Docker. Older data in `database/data/*.db` is left as is and still used when the API is started by hand without `DATA_DIR`.
- The Docker stack runs `NODE_ENV=development` so the retired license model does not block admin writes; the API joins the PostgreSQL service in 6.2.

## Verification (2026-12-15, one-command local run)

- `npm run test:coverage`: API 17 files, 383 passed + 3 expected failures, 100% on all four metrics; UI 10 files, 183 passed + 2 expected failures. Build, UI lint (known warnings only) and both test type-checks pass.
- Local: `npm start` seeded from `dev/` (admin sign-in, 7 members in their intended states after the lifecycle pass, UI 200); `.\run.cmd -demo -reset` seeded from `demo/`. Killing the API made the runner stop Vite and exit 1. A second start was refused on port 5000.
- Docker (Desktop 29.10, Compose 5.8): `-docker -demo` built both images and served the UI on 8080; sign-in, the member list, and a CSRF-protected `POST /api/seed/reset` worked through nginx. `-docker -dev -reset` seeded from `dev/`; starting `-docker -demo` beside it was refused with a pointer to the running stack. Ctrl+C in a real terminal was not exercised (background runs were stopped by killing the processes or with `docker compose down`). macOS/Linux and `run.sh` were not run.

## Scope note (2026-12-15, 100% UI test coverage)

- Added Vitest 5, jsdom, Testing Library (`react`, `user-event`, `jest-dom`), and `@vitest/coverage-v8` to `ui/`, with `ui/vitest.config.ts` (100% thresholds on all four metrics, UTC time zone), `ui/test/setup.ts`, `ui/tsconfig.test.json`, and the Windows drive-letter launcher `ui/scripts/vitest.mjs`.
- `ui/test/` has 10 files (183 tests + 2 known defects): the API service against a stubbed `fetch`, branding, the local-storage fallback, the entry point, every admin and member component, and `App`. Components are tested by role, label, and text, with `apiService` methods spied on.
- `ui/src` changes: 9 `v8 ignore` comments for unreachable code (each with its reason), the auto-renew checkbox handler moved into a named function so it can carry one, and a redundant `else if (action === 'cancel')` in `MembershipLifecyclePanel` simplified to `else`. No behavior changed.
- CI: the shared **Unit tests** job now also installs the UI and runs its tests with the coverage gate (even when the API tests fail), publishes a UI summary, and uploads `ui-test-results`. **Build** also type-checks the UI tests. The summary script moved to `scripts/ci-summary.mjs` and takes a title (`API`/`UI`).
- Root scripts: `npm test` and `npm run test:coverage` now run both packages; `npm run test:api` and `npm run test:ui` run one.
- Docs: `CLAUDE.md` has the git workflow and the UI test guide, and the coverage rule now covers the UI; `.github/copilot-instructions.md` matches.

## Verification (2026-12-15, 100% UI test coverage)

- `npm run test:coverage --prefix ui`: 10 files, 183 passed + 2 expected failures; **100% statements (1418), branches (977), functions (419), lines (1289); 27 files fully covered.**
- The UI gate fails when it should: one untested function in `src/utils/membership.ts` made it exit 1; removed afterwards.
- Both known UI defects were confirmed to fail for the stated reason (for example the preset returned `2027-04-14`).
- UI build, lint (exit 0, 5 known warnings), and test type-check pass; actionlint reports no problems in any workflow.
- The pipeline ran in order on `main` for merge commit `cd9d6a7`: Build → Main unit tests → Smoke and regression, all passing. PR #1's required checks passed before it merged.

## Scope note (2026-12-14, CI pipeline)

- Replaced `.github/workflows/ci.yml` with `build.yml`, `pr-unit-tests.yml`, `main-unit-tests.yml`, `smoke-regression.yml`, and the shared `unit-tests.yml`. Main unit tests and Smoke and regression are chained with `workflow_run` and test the exact commit the previous stage used. A gate job fails Main unit tests when Build failed, so Smoke and regression cannot start on a broken build.
- Added `api/scripts/ci-summary.mjs`, which turns Vitest's JSON results and c8's coverage summary into the job summary: totals, known defects, results by file, failed tests with their errors, and coverage. Build writes a per-step result table and emits UI lint findings as annotations (`oxlint --format=github`).
- The smoke and regression jobs are placeholders that pass with a notice.
- Verified locally: the summary script on a passing run and on a deliberately failing test; actionlint (Docker) reports no problems in any workflow. The GitHub runs are verified after push (see below).

## Scope note (2026-12-14, 100% API test coverage)

- The user asked for 100% unit test coverage of everything built so far, plus instructions for future work. Decisions: API now, UI next. Exclude only the retired license code. All four metrics at 100%.
- Coverage collection: `npm run test:coverage` runs Vitest under c8 (`api/scripts/vitest.mjs --coverage`, thresholds in `api/.c8rc.json`). The API processes started by the integration tests inherit `NODE_V8_COVERAGE` and exit gracefully through an IPC disconnect (`test/helpers/exit-on-disconnect.mjs`). Unit tests load `src/` natively through tsx (`test.server.deps.external`) and flush coverage with `v8.takeCoverage()` (`test/helpers/setup.ts`). c8 merges both.
- Tests reorganized: `api/test/integration/` (black-box, 12 files, including new ones for orientations, member admin, studio/branding/seed/diagnostics, configuration and startup, and edge cases) and `api/test/unit/` (in-process, 5 files: pure logic, `db.ts`, failure injection for every route's error path, and internal states).
- `src/` changed only by adding 9 `c8 ignore` comments, each with its reason. No behavior changed.
- CI now runs `npm run test:coverage` instead of `npm test` and uploads the `api-coverage` report artifact. The coverage rule is in `CLAUDE.md` ("Test coverage rule") and `.github/copilot-instructions.md`.
- **Incident, fixed:** during development, a unit-test worker imported `src/branding.ts` (and so `src/db.ts`) without `DATA_DIR` set, and NeDB opened the real `database/data/`. The `.db` files were not modified (timestamps and contents unchanged), but NeDB left truncated `*.db~` temp files and an empty `orientation-requests.db`. Those artifacts were deleted, restoring the folder's 12 original files. Root cause fixed: `test/helpers/setup.ts` now gives every worker a throwaway `DATA_DIR` before any test file loads.

## Verification (2026-12-14, 100% API test coverage)

- `npm run test:coverage`: 17 test files, 376 passed and 3 expected failures (known defects); **100% lines, statements, functions, and branches** over `api/src` (excluding `types.ts` and the retired license files). Four consecutive runs had identical results, and a plain `npm test` run passed too.
- The gate fails when it should: adding one untested function to `src/attendance.ts` made `npm run test:coverage` exit 1 (functions 98.61%), naming the file and lines. The function was then removed.
- `npm run build`, UI lint (exit 0, 5 known warnings), and the test type-check pass.
- After the final runs, the real `database/data/` still had only its 12 original files with their 2026-10-12 timestamps, and no test temp directories remained.
- GitHub Actions run [49461030038](https://github.com/palkalaiselvand/gym-studio/actions/runs/49461030038) on commit `a3f0e80` (Ubuntu, Node 24): every step passed, including the 100% coverage gate, and the `api-coverage` report artifact was uploaded.

## Scope note (2026-12-14, milestone 6.0: test harness and CI)

- Added Vitest 5 to `api/` and a black-box API integration suite in `api/test/` (7 files, 109 tests). Each file starts the real API (`node --import tsx src/server.ts`) on a free port against its own temp `DATA_DIR`, with API env vars stripped and `api/.env` disabled, and talks HTTP only. Helpers: `helpers/server.ts` (process lifecycle), `helpers/client.ts` (cookie + CSRF like the SPA), `helpers/fixtures.ts` (enroll, activate, staff, dev license).
- Coverage, matching the roadmap's 6.0 list: auth and CSRF (`auth.test.ts`), enrollment and member cap, including a concurrent-enrollment cap race (`enrollment.test.ts`), lifecycle: pause, resume, upgrade, downgrade, cancel, retention offers (`lifecycle.test.ts`), booking, waitlist, promotion, and a last-spot race (`classes.test.ts`), facility tickets and member reports (`facility.test.ts`), the restricted-admin drill for an expired license and for an unlicensed production deployment (`restricted-admin.test.ts`), and the admin export (`export.test.ts`).
- Added `.github/workflows/ci.yml`: on every push and pull request, Node 24 on Ubuntu runs `npm ci` (api, ui), `npm run build`, UI lint, `npm run typecheck:test --prefix api`, and `npm test --prefix api`.
- Added `api/scripts/vitest.mjs`, which the npm test scripts use. On Windows, Vitest started from a working directory with a lowercase drive letter (`c:\…`) loads itself twice and fails every file with "Vitest failed to find the runner". Reproduced every time from `c:\`, never from `C:\`. The launcher starts Vitest from the canonical path.
- No application code changed.

## Verification (2026-12-14, milestone 6.0)

- Local run of the full CI sequence on Windows 11, Node 24.5: `npm ci` in `api/` and `ui/`, `npm run build`, UI lint (exit 0, 5 known warnings), test type-check, and `npm test`: **7 files, 107 passed, 2 expected failures (the known waitlist defect), about 7 s.** Four further full runs with the Vitest cache cleared also passed.
- The suite catches regressions: disabling the missing-CSRF-token check failed 2 tests; disabling the expired/unlicensed admin-write restriction failed 14. Both mutations were reverted (`src/` unchanged).
- The real `database/data/` files were unchanged after the suite ran (timestamps compared). No temp data dirs or API processes were left behind.
- `npm test` passes when started from both `c:\` and `C:\` working directories.
- GitHub Actions run [49456328130](https://github.com/palkalaiselvand/gym-studio/actions/runs/49456328130) on commit `6396446` (Ubuntu, Node 24): every step passed (install, build, UI lint, test type-check, API suite). This meets 6.0's done-when. Per-test counts in CI were not read: the job logs need GitHub sign-in.

## Scope note (2026-12-14, SaaS re-scope)

- **Documentation-only session.** No code changed. The user decided to turn the product into a multi-tenant SaaS (tenant = studio business with one or more locations; shared PostgreSQL behind loosely coupled repository ports; seats per tenant; unlimited expiring sales demo tenants; strict per-tenant data isolation), replacing the self-hosted model.
- Updated: Pillar 8 PRD (rewritten and renamed to `08_saas_platform_multitenancy.md`), roadmap (Phase 6 re-scoped into milestones 6.0–6.6, Phase 7 adds platform billing, §8.1 backlog), master PRD README (commercial model, personas, NFR 6.3, domain model), Pillar 5 tenancy note, solution architecture (tenancy, repository ports, RLS, collection mapping), `CLAUDE.md`, `.github/copilot-instructions.md`, root/api/database READMEs, and a superseded notice on the self-hosted runbook.
- Baseline at the end of this session: `npm run build` passed and UI lint had 0 errors (5 known warnings).

## Scope note (2026-11-11)

- This session was explicitly scoped to remaining Phase 6 productization work, excluding payment, billing, and authentication changes. Added the off-host backup runner and signed offline image bundle workflow. Infrastructure templates, commercial policy decisions, and customer-side acceptance drills remain open rather than being represented as complete without the required platform or customer environment.

## Housekeeping

- Login throttling is in-memory and IP-based.
- `/api/seed/reset` re-seeds demo data and clears member accounts, bookings, enrollments, access passes, and orientation requests. Branding is kept. It is replaced by demo-tenant reset in milestone 6.5.

## Verification (2026-10-13)

- `npm run build:api` passed after the entitlement changes.
- Isolated capacity smoke passed: SKU feature ceilings are applied, concurrent member reservations cannot exceed the configured cap, rejected attempts do not consume a slot, and released slots can be reserved.
- Isolated API smokes passed: non-entitled branding/network writes, over-cap enrollment before any member/account write, and a seed reset exceeding the member cap are rejected; existing member data and facility safety reads remain available.
- Sample branding defaults were made customer-neutral; API/UI builds passed, studio seed JSON parses, and the former Apex branding is absent from API/UI defaults and demo studio data.
- Branding supports validated, persisted dark/light theme and font family preferences with UI-wide CSS application; API and UI production builds passed.
- Manual orientation requests passed API/UI builds and lint; isolated API smoke passed for auth boundaries, past-date rejection, single-pending-request enforcement under concurrent submissions, member cancellation, staff confirmation, and member-owned request visibility. Orientation records are included in admin export and are removed on member deletion and demo reset.

## Prior verification (2026-10-12)

- `npm run build` passed for API and UI.
- `npm run lint --prefix ui` passed with existing purity/state-in-effect warnings; no lint errors.
- Ed25519 CLI key generation/signing and escaped-newline public-key verification passed; invalid/tampered signatures were rejected.
- Isolated production API smoke passed: unlicensed/expired admin writes are denied; license import/renewal, check-in, access verification, export, and diagnostics remain available.
- Isolated backup/restore round-trip passed; corrupted snapshots were rejected before replacing active data.
- Development UI and API health endpoints responded with HTTP 200. Docker is not installed in the implementation environment, so Compose/Docker image builds were not run.

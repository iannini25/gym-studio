# Copilot instructions

## Purpose

This repository is a staged gym-management demo that evolves in implementation phases. The goal of any AI coding agent is to implement the next feature slice in the approved roadmap sequence without drifting into deferred or out-of-scope work. Follow the product roadmap and the current progress tracker before selecting a feature or patch.

## Required reading order before new work

Before editing code, read these in order:

1. `PROGRESS.md` — current delivery status and last completed work.
2. `product requirement/07_iterative_implementation_roadmap.md` — authoritative roadmap and phase sequencing.
3. The PRD for the active phase, e.g.:
   - `product requirement/01_gym_studio_maintenance.md` for facility/maintenance work
   - `product requirement/02_gym_studio_offerings.md` for studio offerings and scheduling
   - `product requirement/03_members_enrollment.md` for member onboarding
   - `product requirement/04_membership_maintenance.md` for lifecycle work
   - `product requirement/08_saas_platform_multitenancy.md` for the active Phase 6 (multi-tenant SaaS) work
4. `docs/solution-architecture.md`: the target architecture. During Phase 6 it is also the **active migration target**, especially §5.1 (repository ports), §7.4 (tenancy and RLS), §7.5 (collection mapping), and §21 (migration path).

Do not infer scope from memory or from unrelated docs alone. The roadmap is the canonical ordering mechanism.

## Product and architecture reality

- The app is a TypeScript full-stack demo with two separately run services:
  - `api/` is an Express REST API.
  - `ui/` is a React + TypeScript SPA.
- **Commercial direction (2026-12-14):** The product is a vendor-operated **multi-tenant SaaS**. Each studio business is a tenant with one or more locations and sees only its own data. All tenants share one PostgreSQL database behind loosely coupled repository ports. Tenants get staff seats, and sales can create unlimited expiring demo tenants. The self-hosted model (offline license files, installer, air-gapped bundles) is retired.
- The database is PostgreSQL (since milestone 6.2). It stores tenants (`TenantRepository`, a platform repository with no `TenantContext`), background jobs run once per tenant, and HTTP requests still act for the default tenant until milestone 6.3 resolves the tenant from the session or slug. Routes, services, and jobs reach it only through the repository ports in `api/src/application/persistence.ts`; the PostgreSQL adapter with its versioned migrations (`api/src/infrastructure/persistence/postgres/`) is the only code that imports the driver. The API needs `DATABASE_URL` (optional `DATABASE_SCHEMA`). An in-memory adapter (`api/src/infrastructure/persistence/memory/`) serves tests, and every adapter must pass the shared repository contract suite (`api/test/contract/`). The API tests need PostgreSQL: the test launcher starts one in Docker unless `TEST_DATABASE_URL` is set.
- `database/seeds/dev/` (small, one member per lifecycle state) and `database/seeds/demo/` (the full set; default, and what tests count) contain seed JSON used to initialize a clean state, chosen by `SEED_PROFILE`; `database/seeds/` as a whole and becomes demo-tenant templates in milestone 6.5. Leftover `database/data/*.db` files are retired NeDB state; never commit them.
- `docs/solution-architecture.md` describes the target multi-tenant PostgreSQL design. Phase 6 milestones migrate toward it step by step. Don't assume a step exists until `PROGRESS.md` says it is done.

## Current implementation constraints

- Payment processing remains explicitly deferred to Phase 7. Do not implement payment collection, card tokenization, recurring billing, settlement, or revenue reconciliation unless the task explicitly targets the final Phase 7 work.
- Keep the current no-payment architecture intact. Any feature work should preserve the existing membership lifecycle semantics and offline/manual payment confirmation patterns.
- Phase ordering matters more than feature richness. If there is a next phase, implement only that phase’s slice instead of broadening scope prematurely.
- Validation is build + UI lint + test type-check + `npm run test:coverage` (Vitest; integration tests in `api/test/integration/`, unit tests in `api/test/unit/`, the repository contract suite in `api/test/contract/`). CI runs them as a pipeline: Build (every push) → Main unit tests (after a merge to main) → Smoke and regression (placeholders), plus PR unit tests on pull requests into main. See "CI pipeline" in `CLAUDE.md`. The integration tests are black-box (they start the real API against a temp data dir and use HTTP only) and are the parity baseline for milestones 6.1–6.3: they must keep passing unchanged. See `CLAUDE.md` for how the tests work.
- **100% test coverage is mandatory for API and UI code** (lines, statements, functions, and branches; enforced by `api/.c8rc.json`, `ui/vitest.config.ts`, and CI). Write the tests in the same change as the code, covering every outcome: success, validation errors, authorization failures, 404s, failure paths, and (in the UI) loading, empty, and error states. Never lower the thresholds or add exclusions. Use ignore comments (`c8 ignore` in the API, `v8 ignore … -- @preserve` in the UI) only for genuinely unreachable code, with a comment saying why. Tests must never touch a real database: they use `TEST_DATABASE_URL` with throwaway schemas. See `CLAUDE.md`.
- **Git workflow:** always start from the latest `main` (`git switch main && git fetch --prune origin && git pull --ff-only`), create a feature branch (`feat/…`, `fix/…`, `test/…`, `ci/…`, `docs/…`, `chore/…`), push it, open a pull request into `main` (`gh pr create --base main`), and turn on auto-merge (`gh pr merge --auto --merge`). `main` is protected and merges only when **Build and lint** and **tests / Unit tests** pass. Never commit to `main` directly.
- **Tenant isolation is non-negotiable** (from milestone 6.3): the tenant comes from the server session or URL slug, never the request body. Tenant-owned repository methods take a `TenantContext`. Every tenant-scoped endpoint has a cross-tenant isolation test. Platform users never read tenant member data. Demo reset and seed operations only touch demo tenants.
- **Persistence decoupling** (from milestone 6.1): business logic, routes, and jobs use repository ports only. Database driver or SQL code lives only in `infrastructure/persistence/<adapter>/`.

## Project structure

- `api/src/server.ts` is the composition root: it creates the persistence adapter, registers it, initializes data, and mounts routers under `/api`.
- `api/src/routes/` contains endpoint handlers; each router should be mounted in the server with the correct prefix.
- `api/src/application/persistence.ts` defines the repository ports, the unit of work, and the registry; `api/src/application/tenancy.ts` defines `TenantContext`.
- `api/src/infrastructure/persistence/postgres/` owns the PostgreSQL repositories (`index.ts`) and the schema migrations (`migrations.ts`).
- `api/src/application/data-setup.ts` owns startup preparation, the admin bootstrap, seeding, and the demo reset, through the ports.
- `api/src/types.ts` defines backend domain model types.
- `ui/src/App.tsx` owns global state and orchestration.
- `ui/src/components/admin/` and `ui/src/components/member/` contain view logic and feature UI.
- `ui/src/services/apiService.ts` and `ui/src/services/storageService.ts` are the integration points for all API and offline-cache access.
- `ui/src/types/index.ts` mirrors API-facing types used by the client.

## Coding standards for this repo

- Keep API endpoints grouped in `api/src/routes/` and mount each router in `api/src/server.ts`.
- Route paths are relative to the mounted prefix. Example: `/` in the member router maps to `/api/members`.
- Use NodeNext module resolution in API TypeScript files. Keep `.js` extensions on relative imports.
- Preserve the API response envelope in all endpoints: usually `{ success, data }` or `{ success, error }`.
- Update both backend and frontend type definitions when a contract changes.
- Keep persistence and offline-fallback behavior centralized in the service layer instead of embedding localStorage or custom fetch logic inside components.
- Keep seed changes in `database/seeds/`.
- When a feature is full-stack, update both the API and UI in the same change; do not leave backend/API work or front-end state mismatched.
- Prefer implementing the minimum meaningful slice needed for the chosen phase instead of creating a broad, speculative framework.

## Implementation workflow for AI agents

1. Read `PROGRESS.md` and the roadmap before making code changes.
2. Identify the active phase and the exact feature slice being implemented.
3. Inspect the relevant API route, service, and UI components that are closest to the requirement.
4. Keep scope to one phase and one capability area at a time.
5. Update the related model types and seed data if the feature requires new public structure.
6. Validate with the smallest relevant command, usually `npm run build` from the repo root.
7. Update `PROGRESS.md` at the end of the session to reflect new work and current phase status.

## Phase and scope guardrails

- Do not drift to Phase 7 payment or settlement work unless the task is explicitly about payment processing.
- The PostgreSQL and multi-tenancy migration **is** the active Phase 6 task. Implement it one milestone at a time (6.0 → 6.6) as listed in the roadmap. Don't jump ahead (for example adding RLS before the repository ports exist) or add microservices or cross-service patterns.
- Do not extend the retired self-hosted tooling (license files, installer, air-gapped bundles, NeDB backup/update scripts) except to remove it in milestone 6.6.
- Do not add “nice-to-have” features that are not part of the current roadmap phase unless they are required for correctness in the current feature slice.
- Use the product requirement documents as the source of truth for business behavior. Use the architecture doc to understand the intended future direction, not the current runtime shape.

## Reference documents

- Roadmap: `product requirement/07_iterative_implementation_roadmap.md`
- Project tracker: `PROGRESS.md`
- Facility/operations phase: `product requirement/01_gym_studio_maintenance.md`
- Offerings/scheduling phase: `product requirement/02_gym_studio_offerings.md`
- Membership lifecycle: `product requirement/04_membership_maintenance.md`
- SaaS platform and multi-tenancy (active Phase 6): `product requirement/08_saas_platform_multitenancy.md`
- Architecture target state: `docs/solution-architecture.md`

## Build and validation commands

Run from the repository root unless a command explicitly changes directory:

| Purpose | Command |
| --- | --- |
| Build API and UI | `npm run build` |
| Build API only | `npm run build:api` |
| Build UI only | `npm run build:ui` |
| Lint UI | `npm run lint --prefix ui` |
| Run API in watch mode | `npm run dev:api` |
| Run UI dev server | `npm run dev:ui` |
| Run UI + API + data in one command | `npm start` (dev seed), `npm start -- -demo`, `npm start -- -docker [-demo]`, add `-reset` to reseed (`scripts/run.mjs`) |
| Start built API | `npm run start:api` |
| All tests + 100% coverage gates (what CI runs) | `npm run test:coverage` |
| All tests without coverage | `npm test` (or `npm run test:api` / `npm run test:ui`) |
| Type-check the tests | `npm run typecheck:test --prefix api` and `--prefix ui` |

CI (`.github/workflows/`): **Build** compiles and lints on every push; **PR unit tests** runs the API and UI suites, each with its 100% coverage gate, on pull requests into main; **Main unit tests** runs it after Build passes on main; **Smoke and regression** (placeholders for now) runs after that passes.

## Final rule for contributions

If an implementation choice is unclear, prefer the interpretation that preserves roadmap sequencing, tenant isolation, and loose coupling to the database, and that delivers the current Phase 6 milestone in its smallest verifiable form, over a more ambitious design.

# Gym Studio Platform — Solution Architecture

**Status:** Proposed implementation baseline (revised 2026-12-14 for the multi-tenant SaaS model)
**Audience:** Engineering, QA, Security, Platform Operations
**Source of truth:** Product requirements in [`../product requirement/README.md`](../product%20requirement/README.md) and its Pillar 1–6 and Pillar 8 specifications.
**Purpose:** Translate the approved product requirements into an implementable target design. This document describes the target, not the current prototype. §21 describes the incremental path from the prototype.

## 1. Executive summary

Build the product as a **vendor-hosted, multi-tenant modular monolith** with:
- a React web client;
- a TypeScript/Node.js API;
- one shared PostgreSQL database as the system of record for all tenants;
- a PostgreSQL-backed job runner.

Keep domain modules independently structured behind application ports so they can be extracted only when scale or team ownership demonstrates a need. Ship services as portable containers.

**Tenant isolation.** Each studio business is a **tenant**, and the tenant is the data-isolation boundary. Every tenant-owned row carries `tenant_id`; location-scoped rows also carry `location_id`. Isolation is enforced in two independent layers: tenant-aware repository ports in the application, and PostgreSQL row-level security in the PostgreSQL adapter. A cross-tenant isolation test suite proves it. Platform users (vendor staff) manage tenants through a separate control plane and do not read tenant member data.

**Loosely coupled persistence.** Business logic depends only on repository interfaces. All database-specific code (driver, SQL, migrations, RLS) lives inside a persistence adapter, and a shared repository contract test suite defines the behavior every adapter must provide. Moving to another database technology means writing a new adapter that passes that suite.

The current repository is a prototype. It has React/TypeScript and Express/TypeScript, database-backed session authentication with RBAC and CSRF, and NeDB file storage for a single studio, with data access spread across route handlers. Do not use prototype behaviors as production requirements. The migration path is Phase 6 milestones 6.0–6.6 in the roadmap.

## 2. Requirements and architectural decisions

### 2.1 Requirements that drive the design

| Requirement | Architectural consequence |
|---|---|
| Many studio businesses share one platform and one database; each sees only its own data | Tenant context from the server session or URL slug only; tenant-aware repository signatures; PostgreSQL row-level security; composite tenant foreign keys; cross-tenant isolation tests as a CI gate. |
| Database technology must stay replaceable | Repository ports owned by the application layer; adapters own driver/SQL/migrations; shared adapter contract tests; app-generated UUIDs; no persistence types outside adapters. |
| Vendor operates the platform; sales needs disposable demo studios | Platform control plane (tenants, plans, seats, demo tenants, platform users, audit), separate from tenant data paths. |
| Member and turnstile access continues through WAN/vendor outages | Local edge verifier, signed entitlement cache, bounded offline operation, durable synchronization. |
| Booking/resource constraints and financial operations must be correct | PostgreSQL as authoritative store; atomic transactions, uniqueness/exclusion constraints, idempotency, append-only ledgers. |
| PII, waivers, and health-screening responses require protection | Data classification, least privilege, field-level protection for sensitive health data, redaction, access/change audit. |
| Integrations span payments, wallet passes, SMS/email, IoT, and aggregators | Provider-neutral interfaces; asynchronous delivery, retries, idempotent webhook handling, explicit integration status. |
| Continuous vendor-operated releases without downtime for all tenants | Versioned expand/contract migrations run as a controlled release step, PITR backups, per-tenant export and deletion. |

### 2.2 Decisions

1. **Architecture style:** Modular monolith first; no microservices in the initial product.
2. **Primary database:** PostgreSQL (open-source; a compatible managed PostgreSQL service is acceptable because the vendor operates the platform) is the single shared system of record for all tenants' operational, booking, membership, and financial state. A document-file database (the prototype's NeDB) is not suitable for the required concurrency, transactional, and isolation guarantees.
3. **Background work:** Durable PostgreSQL-backed queue (pg-boss or equivalent) for scheduled jobs and outbox dispatch. Avoid requiring Redis or Kafka for baseline operation. Jobs carry and set tenant context explicitly.
4. **Identity:** Database-backed authentication (scrypt password hashes, opaque HttpOnly session cookies, CSRF tokens) continues. Tenant users and platform users are separate account types with separate sessions. OIDC/SSO and MFA can be added later behind an identity port. Enforce application authorization in the API regardless of the identity source.
5. **Service/API:** Node.js LTS, TypeScript strict mode, Express (upgrade to 5 by a controlled change), REST/JSON API.
6. **Tenant boundary:** The tenant (studio business) is the data-isolation boundary within one shared database, as specified in §7.4. `location_id` scopes records within a tenant; it is not a security boundary in the first release.
7. **Payments:** Hosted payment fields/redirect flow and provider tokens only; no raw card or bank-account data on platform servers.
8. **No silent data fallback:** Local browser storage may support explicitly labeled demo/read-only behavior, but it must not impersonate successful server-side mutations or become a production system of record.
9. **Persistence decoupling:** Repository ports and a unit-of-work port are defined in the application layer. Concrete adapters (PostgreSQL for runtime, in-memory for tests, NeDB only transitionally) live under infrastructure and are selected at the composition root. See §5.1.
10. **Commercial model:** Vendor-operated multi-tenant SaaS. Offline license files, customer installers, air-gapped bundles, and customer-run updates are retired. Plan entitlements and tenant suspension replace license enforcement.

These choices are a recommended baseline. Framework/provider selection for payment, identity, wallet, messaging, hardware, and object storage must be confirmed during the corresponding phase and recorded as ADRs before implementation.

## 3. System context and deployment topology

```mermaid
flowchart LR
    Member[Member web/mobile client]
    Staff[Tenant staff/admin web client]
    Platform[Platform console: platform-admin / platform-sales]
    Edge[Location edge controller / turnstile]
    UI[React SPA]
    API[API modular monolith]
    Jobs[Background worker]
    DB[(Shared PostgreSQL, tenant_id + RLS)]
    Blob[(Platform object storage, tenant-prefixed keys)]
    IdP[Optional SSO / OIDC provider]
    Pay[Payment provider]
    Msg[Email / SMS / push provider]
    Wallet[Apple / Google Wallet]
    Devices[IoT / access-control devices]

    Member --> UI
    Staff --> UI
    Platform --> UI
    UI --> API
    API --> DB
    Jobs --> DB
    API --> IdP
    API --> Pay
    Jobs --> Pay
    Jobs --> Msg
    Jobs --> Wallet
    API --> Blob
    Edge <-->|Signed tenant/location policy sync and queued events| API
    Devices --> Edge
```

### 3.1 Environments

- **Local development:** API, worker, and UI run from source. PostgreSQL runs in a local container or comes from `DATABASE_URL`. Tests can use the in-memory repository adapter. Seed templates create sample tenants. Fake payment and messaging adapters are used.
- **Staging:** Same container images as production, a separate PostgreSQL instance, synthetic tenants only. Release candidates and migrations are validated here.
- **Production (multi-tenant):**
  - stateless API and worker containers behind a TLS reverse proxy or ingress;
  - PostgreSQL with HA, automated backups, and point-in-time recovery;
  - private object storage, a secrets manager, and monitoring.
  
  All real tenants and sales demo tenants (`is_demo = true`) live here and are isolated identically.

All environments use the same application artifacts and database migrations. Differences belong in configuration and adapter selection, not conditional business logic. The hosting provider is a vendor choice. Avoid hard dependencies on one provider's proprietary services so the platform stays portable.

### 3.2 Runtime components

| Component | Responsibility |
|---|---|
| Web SPA | Member and staff workflows; no authority for permissions, membership eligibility, capacity, or billing decisions. |
| API | Authenticated REST boundary; validates input, establishes tenant/user context (or platform-user context for the control plane), calls use cases, returns stable API contracts. |
| Domain modules | Business rules and state transitions for members, enrollment, contracts, offerings, bookings, attendance, facilities, loyalty, network, and platform/tenancy. |
| PostgreSQL | Shared source of truth for all tenants, with row-level security on tenant-owned tables; transactional invariants, audit records, outbox, and job queue persistence. |
| Worker | Scheduled lifecycle jobs, outbox delivery, notification, reconciliation, settlement, integrations, and retryable workflows. |
| Edge controller | Local cryptographic access validation, encrypted bounded cache, local event queue, and eventual synchronization. It does not own membership billing or the authoritative ledger. |
| Object storage | Platform-operated private storage for logos, photos, waiver/contract artifacts, and tenant exports under tenant-prefixed keys; metadata and hashes remain in PostgreSQL. |
| Reverse proxy / ingress | TLS termination, same-origin routing, request-size limits, security headers, and deployment-level rate limits. |

## 4. Clean architecture and code organization

### 4.1 Dependency rule

Dependencies point inward:

1. **Domain:** entities, value objects, policies, domain events. No Express, PostgreSQL, cloud SDK, or UI imports.
2. **Application:** use cases, command/query DTOs, authorization requirements, ports (interfaces), and transaction boundaries. Depends on Domain.
3. **Adapters / Infrastructure:** PostgreSQL repositories, payment and messaging clients, object storage, OIDC integration, queue, device protocols, logging. Implements application ports.
4. **Presentation:** Express routes/controllers, request schemas, response mapping, React UI. Calls application use cases; it does not contain core business rules.
5. **Composition root:** application startup wires concrete adapters and modules.

```text
api/src/
  app/                         # composition root, configuration, server lifecycle
  shared/
    domain/                    # shared IDs, clock, money, result/error types
    application/               # transaction, authorization, event, pagination ports
    application/               # + TenantContext, UnitOfWork port
    infrastructure/
      persistence/
        postgres/              # pool, tenant-scoped transactions (SET LOCAL app.tenant_id), migrations, RLS
        memory/                # in-memory adapter for fast tests and contract-suite proof
      logging/                 # Pino setup, redaction, request context (tenant_id, request_id)
      queue/                   # worker and durable job setup
    http/                      # middleware, error mapping, API versioning
  modules/
    identity/
    studios/
    members/
    enrollment/
    memberships/
    offerings/
    bookings/
    attendance/
    facilities/
    payments/
    loyalty/
    network/
    platform/                  # tenants, locations, plans, seats, invites, demo tenants, platform users, platform audit
    reporting/
    <module>/
      domain/
      application/
      infrastructure/
      presentation/
      index.ts                 # exported module boundary
  workers/                     # job handlers composed from application use cases
```

The UI follows feature-based organization:

```text
ui/src/
  app/                         # routes, providers, app shell
  features/<feature>/
    api/                       # typed API calls
    components/
    hooks/
    pages/
    schemas/
    types/
  shared/
    api/                       # fetch client, Problem Details handling
    components/
    auth/
    design-system/
```

Module internals are private. A module may call another module through an application port or a published use case, never by reaching into its database tables/repository implementation. Do not create generic shared abstractions until at least two real consumers justify them.

### 4.2 Module ownership

| Module | Owns |
|---|---|
| Identity & access | Tenant user and platform user accounts, roles, sessions, invites, permissions; optional external identity subject mapping. |
| Tenant configuration | Per-tenant settings and branding, location records, hours, rules, theme, timezone, currency. |
| Members & enrollment | Member profile, applications, waivers, health screening, identity verification references. |
| Memberships & billing | Plans, contracts, entitlements, freezes, plan changes, cancellation, invoices, payment attempts, dunning. |
| Offerings & resources | Offering catalog, instructors, zones, schedule templates, generated slots, capacity policy. |
| Bookings & attendance | Reservations, waitlists, promotion windows, check-in, no-show, access validation events. |
| Facilities | Assets, preventive maintenance, work orders, inspections, sanitation, telemetry. |
| Commerce | Retail inventory, POS transactions, PT credit packs, revenue ledger and reconciliation. |
| Loyalty & perks | Streaks, challenges, points ledger, referrals, partner perks and coupon redemption. |
| Network | Agreements, roaming eligibility, usage ledger, disputes, settlement batches; cross-tenant agreements are explicit, mutual, and exchange minimal entitlement data only. |
| Platform (control plane) | Tenants and lifecycle, plans and entitlements, seat/location/member caps, onboarding invites, demo tenants and templates, platform users, platform audit, tenant export/deletion, platform diagnostics. Never exposes tenant member data to platform users. |

Pillar sequence is the delivery order, not a reason to implement a separate service per pillar. The roadmap's Phase 0–7 gates remain the delivery baseline.

## 5. Design patterns and transaction model

- **Use-case/service layer:** One application handler per meaningful operation (e.g., `BookClass`, `FreezeMembership`, `RecordCheckIn`). It owns orchestration and authorization checks.
- **Repository pattern:** Domain-facing interfaces (ports) with swappable adapter implementations (PostgreSQL at runtime). Repositories express aggregate operations, not generic CRUD for every table. See §5.1.
- **Ports and adapters:** Payment, identity, notifications, wallet, object storage, hardware, and aggregator integrations are interfaces with independently testable adapters.
- **Domain state machines:** Use explicit allowed transitions for enrollment, contracts, bookings, maintenance tickets, and settlement disputes. Reject invalid transitions with a typed domain error.
- **CQRS selectively:** Use separate read queries/projections where dashboards or search need efficient joins/aggregates. Do not introduce a separate event store or duplicate write model initially.
- **Transactional outbox:** Persist business state and outbound event/job in the same PostgreSQL transaction. Workers publish after commit and mark delivery; consumers are idempotent.
- **Idempotency:** Require idempotency keys for payment/booking/enrollment and external webhook operations that can be retried. Persist key, request hash, result reference, and expiry in the same transaction.
- **Optimistic concurrency:** Add `version` or use `updated_at`/ETag on user-editable records. Return `409 Conflict` for stale updates instead of overwriting newer changes.
- **Policies/specifications:** Encapsulate eligibility, cancellation cutoff, freeze limits, tier benefits, plan-feature gates, seat caps, and tenant-suspension rules as named policies, testable without infrastructure.

### 5.1 Repository ports and persistence portability

The goal is that replacing PostgreSQL with another technology touches only one adapter folder and its migrations.

1. **Ports belong to the application layer.** Each port is a TypeScript interface (`MemberRepository`, `ClassBookingRepository`, `TenantRepository`, …) that speaks domain types only. Ports never expose driver types, SQL fragments, query-builder objects, ORM entities, cursors, or database error classes.
2. **Tenant scope is in the signature.** Every method of a tenant-owned repository takes a `TenantContext` (`{ tenantId, locationId?, actor }`) as its first argument, built by HTTP middleware from the server session or the resolved public slug. No method of a tenant-owned repository can query across tenants. Cross-tenant queries exist only on platform repositories (`TenantRepository`, `PlanRepository`, `PlatformUserRepository`, `DemoTenantRepository`), which return metadata and aggregate counts, never member records.
3. **Transactions are a port too.** A `UnitOfWork` port (`run(ctx, async (repos) => …)`) groups multi-record mutations atomically and gives transaction-bound repository instances. Business code never opens connections or transactions directly.
4. **Guarantees are part of the contract.** When correctness needs atomicity, the port method states it, and every adapter must implement it. Examples: `reserveClassSpot` never exceeds capacity under concurrency; `reserveSeat` never exceeds the seat limit; waitlist promotion claims exactly one entry. The PostgreSQL adapter may use row locks, constraints, or RLS; another adapter must provide the same observable behavior.
5. **Shared contract test suite.** One suite of repository tests (CRUD semantics, tenant isolation, uniqueness per tenant, concurrency guarantees, transaction rollback) runs against every adapter. An adapter is done only when it passes the full suite. The in-memory adapter runs it on every commit as continuous proof that business logic does not depend on PostgreSQL.
6. **Portable data conventions.**
   - IDs are UUIDs generated by the application, not database sequences.
   - Timestamps are ISO/UTC at the port boundary; money is integer minor units.
   - Enumerations are application-level constants.
   - Database-specific features (RLS, exclusion constraints, JSONB, `SKIP LOCKED`) are allowed only inside an adapter. They act as defense in depth or optimization, never as the only place a business rule exists.
7. **The composition root selects the adapter.** It picks the adapter from configuration (`DB_DRIVER=postgres|memory`, `DATABASE_URL`) and injects repositories into use cases. Routes and jobs receive use cases or repositories through that wiring; they never import adapters.
8. **Migrations belong to the adapter.** Versioned SQL migrations live with the PostgreSQL adapter and run as a release step using a migration role. Seeds and demo templates are loaded through repository ports, so they work on any adapter.

### 5.2 Atomicity and concurrency rules

Every use case that mutates multiple records executes in one database transaction. Call external providers outside long-running database transactions. Use an outbox/saga workflow for payment confirmation, wallet provisioning, notification, refunds, and settlement transfers; each step is retryable and has a compensating action where possible.

| Operation | Required invariant |
|---|---|
| Booking | Capacity cannot be exceeded; unique active reservation per member/slot; waitlist position is deterministic. Lock the slot row or use a guarded atomic update and retry serialization conflicts. |
| Resource scheduling | Overlapping reservations for an exclusive zone/resource are rejected by a database exclusion constraint using time ranges, not only by UI validation. |
| Waitlist promotion | Claim the next eligible member atomically; promotion offer has an expiry; only one active offer per vacancy; expiration/cancellation cascades idempotently. |
| Membership/billing | Contract transition and invoice/payment-attempt references are consistent. Never mark paid from a client response; verify provider event/signature and reconcile. |
| Loyalty / financial adjustments | Append ledger entries; never edit balances as the only record. Derive or transactionally maintain cached balance from ledger entries. |
| Cross-studio settlement | Usage event is append-only; disputed line items are held individually; a transfer is idempotent and reconciled to provider settlement. |
| Check-in | Duplicate scans are idempotent within the configured window; local edge events use globally unique IDs and deduplicate on sync. |

## 6. Technology stack

The following is the recommended stack; versions must be pinned in lockfiles and deployment images and upgraded on a security cadence.

| Area | Recommendation | Notes |
|---|---|---|
| Runtime | Node.js 24 LTS, TypeScript strict mode | Align API, worker, and shared packages on one runtime/compiler policy. |
| API | Express 5, REST/JSON, OpenAPI 3.1 | Existing API uses Express 4; upgrade in a controlled API foundation change. |
| Validation | Zod (or equivalent schema library) | Validate all external input and environment configuration at boundaries. |
| Database | PostgreSQL 17+ (shared, multi-tenant) | Open-source. A compatible managed PostgreSQL service is acceptable for the vendor-operated platform; the local development profile uses the open-source container image. Pin a tested major version. |
| Database access | `pg` + SQL-first repositories **inside the PostgreSQL adapter only**; versioned SQL migrations with `node-pg-migrate` or equivalent | Keep locking, exclusion constraints, RLS policies, indexes, and transaction semantics explicit. No driver or SQL usage outside `infrastructure/persistence/postgres`. |
| Durable jobs | pg-boss or equivalent PostgreSQL-backed queue | Same HA/backup boundary as the primary database; keep handlers idempotent. |
| Web | React 19, TypeScript, Vite | Retain existing React/Vite SPA direction; use accessible component primitives/design system. |
| Authentication | Database-backed accounts (scrypt), opaque HttpOnly session cookies, CSRF tokens; separate tenant-user and platform-user sessions | OIDC/SSO and MFA may be added later behind an identity port. |
| Studio edge agent | Go (supported release), SQLite on encrypted local storage | Keep the verifier small and hardware-independent; test cryptographic/key storage against supported controller platforms. |
| Logging | Pino structured JSON | Redaction and correlation fields are mandatory. |
| Telemetry | OpenTelemetry SDK; Prometheus-compatible metrics/export; optional Grafana dashboards | Platform-operated. Per-tenant dimensions use `tenant_id` only where cardinality allows; never PII. |
| File/object storage | S3-compatible API via adapter | Private by default, tenant-prefixed keys, short-lived signed URLs. |
| Packaging | OCI containers; Docker Compose for local development and simple hosting | Same immutable images across environments. Kubernetes is optional when scale requires it. |
| Testing | Vitest (or project-standard runner), Supertest, Playwright | Unit, integration, adapter contract, tenant isolation, concurrency, and end-to-end coverage. |

Avoid hard runtime dependencies on a single provider's proprietary database, queue, or secrets features. Managed services that speak open protocols (PostgreSQL, S3-compatible storage, OTLP) are acceptable.

## 7. Data architecture

### 7.1 Relational model and persistence rules

Use normalized relational tables for operational state and explicit JSONB only for bounded, versioned configuration or provider payload snapshots. Store relationships by UUID. Include `tenant_id` on every tenant-owned row and `location_id` on location-scoped rows, and enforce scope in repositories, RLS, and composite foreign keys (§7.4).

Core entities include:

- Platform (not tenant-owned): `tenants`, `plans`, `platform_users`, `platform_sessions`, `platform_audit_events`, `demo_templates`
- Tenant-owned: `locations`, `tenant_settings`, `tenant_users`, `tenant_sessions`, `tenant_invites`, `member`
- `membership_plan`, `membership_contract`, `contract_event`, `freeze_window`, `entitlement`
- `enrollment_application`, `waiver_version`, `waiver_acceptance`, `parq_submission`
- `offering`, `instructor`, `resource_zone`, `schedule_template`, `offering_slot`, `booking`, `waitlist_entry`
- `check_in`, `access_credential`, `edge_sync_event`
- `asset`, `maintenance_ticket`, `maintenance_task`, `inspection`, `sanitation_run`, `telemetry_event`
- `payment_method_reference`, `invoice`, `payment_attempt`, `refund`, `revenue_ledger_entry`
- `loyalty_ledger_entry`, `referral`, `merchant_perk`, `perk_redemption`
- `network_agreement`, `usage_ledger_entry`, `settlement_batch`, `settlement_line`, `dispute`
- `audit_event`, `outbox_event`, `idempotency_record`

Use database constraints for `NOT NULL`, enumerated state checks, uniqueness, foreign-key integrity, and non-overlap of exclusive resources. Every table has a primary key; high-write/large tables have indexes designed from measured query plans. Add `created_at` and `updated_at` to mutable records; immutable events have `occurred_at` and no update path.

### 7.2 Schema conventions

- SQL identifiers: `snake_case`; table names plural; column names descriptive (`member_id`, not `mid`).
- TypeScript: camelCase properties; map database names in repository code.
- IDs: UUID generated by a cryptographically secure UUID library; do not expose sequential database IDs.
- Time: UTC `timestamptz` for instants; `date` for calendar dates; store each location's IANA timezone and calculate schedules in that timezone.
- Money: integer minor units (`amount_cents`) plus ISO 4217 currency. Never use floating-point arithmetic for money.
- Enumerations: uppercase stable values at API/domain boundary; database check constraint or reference table; never rely on UI labels.
- Soft deletion: only where retention/business rules need it; explicit `deleted_at` and audit event. Membership deletion/cancellation is not physical deletion by default.
- PII: separate profile/contact fields from sensitive health/identity evidence; use restricted repository methods and least-privilege database roles.
- Retention and purge: define per-data-class schedules, legal holds, export, and deletion/anonymization policies before production launch.

### 7.3 Sensitive evidence and files

Store files in platform-operated private object storage under a tenant prefix (`tenants/{tenant_id}/…`), not in database blobs or public web paths. Use random object keys, malware scanning where applicable, content-type/size allowlists, short-lived signed access, and encryption at rest. Persist checksum, version, owner, sensitivity class, and retention metadata. Waiver/contract PDFs are immutable evidence; store the exact version, signature metadata, and SHA-256 content hash. PAR-Q responses are highly restricted health data: encrypt at the application field level using envelope encryption (AES-256-GCM with platform key management; per-tenant data keys are recommended), restrict access by explicit permission, and do not duplicate answers into logs, analytics, or general member search.

The PRD's HIPAA/GDPR/CCPA references are design constraints, not proof of legal applicability or certification. As SaaS operator the vendor typically acts as a data processor for each tenant (the controller of its members' data). DPA, subprocessor list, retention, data-subject requests, and breach-notification obligations must be settled by the vendor's legal owner before real member data is onboarded.

### 7.4 Multi-tenancy and isolation

**Model.** `tenants` (customer/studio business) 1─n `locations`. Members, staff users, plans, settings, and branding belong to the tenant. Classes, assets, tickets, check-ins, and access events also belong to a location of that tenant. Platform tables (§7.1) are not tenant-owned and are reachable only by platform-role use cases.

**Enforcement layers.** Each layer independently prevents cross-tenant access:

1. **Context.** HTTP middleware builds `TenantContext` from the server session (tenant user) or from the slug in `/api/public/t/{slug}/…` (anonymous public flows). It is never built from a body or query `tenantId`. Platform sessions cannot use tenant endpoints, and tenant sessions cannot use platform endpoints.
2. **Repositories.** Tenant-owned repository methods require `TenantContext` and always filter and stamp `tenant_id` (§5.1). Out-of-scope lookups return "not found", which maps to HTTP 404.
3. **Database.**
   - Every tenant-owned table has `tenant_id uuid NOT NULL`, `ENABLE` and `FORCE ROW LEVEL SECURITY`, and a policy `tenant_id = current_setting('app.tenant_id')::uuid`.
   - The PostgreSQL adapter runs each tenant unit of work in a transaction that begins with `SET LOCAL app.tenant_id`.
   - The runtime role is not the table owner and lacks `BYPASSRLS`. A separate platform role/connection handles platform tables and tenant provisioning and deletion.
4. **Integrity.**
   - Composite keys and foreign keys include `tenant_id` (for example `(tenant_id, member_id)` references `members(tenant_id, id)`), so a row cannot reference another tenant's row.
   - Unique business keys are per tenant (`UNIQUE (tenant_id, email)`), and indexes lead with `tenant_id`.
5. **Jobs, files, caches, logs.**
   - Background jobs iterate tenants and set the context per iteration.
   - Object keys are tenant-prefixed, and cache keys include `tenant_id`.
   - Log lines include `tenant_id`.
6. **Tests.** A cross-tenant isolation suite runs in CI against the API (every tenant-scoped endpoint) and the repository contract suite (every adapter). The RLS policies get their own tests by querying under a different `app.tenant_id`.

**Seats and caps.** Seat, location, and active-member limits come from the tenant's plan plus overrides. Reservations are serialized per tenant (a row lock on the tenant's usage row in PostgreSQL, or the equivalent guarantee in other adapters) so concurrent requests cannot exceed a cap.

**Demo tenants.** Demo tenants are ordinary tenants with `is_demo = true`, `demo_expires_at`, and a template reference. Template loading and reset run through repository ports inside one unit of work scoped to that demo tenant. A reset never runs on a non-demo tenant; the use case checks this, and the platform audit records it. A scheduled job blocks sign-in to expired demos and purges them after the grace period.

**Tenant deletion and export.** Each repository provides tenant-scoped export and delete operations. A tenant export/delete use case composes them, and they are covered by the contract suite so a new collection cannot be forgotten.

### 7.5 Prototype collection → tenant-scoped table mapping

| Prototype NeDB collection (`api/src/db.ts`) | Target | Scope |
|---|---|---|
| `studio` (single record incl. `partnerGyms`, `merchantPerks`, `loyaltySummary`) | `tenants` + `locations` + `tenant_settings`; network/perk/loyalty data into their own tenant-owned tables when Pillar 5/6 depth is built | platform + tenant |
| `config` (branding) | `tenant_settings.branding` | tenant |
| `users` | `tenant_users` (admin/staff/franchise-owner/member) and `platform_users` (new) | tenant / platform |
| `sessions` | `tenant_sessions`, `platform_sessions` | tenant / platform |
| `members`, `enrollments`, `access_passes`, `orientation_requests` | same names, tenant-owned | tenant |
| `classes`, `class_bookings`, `class_waitlist` | tenant-owned, `classes.location_id` | tenant + location |
| `facility_assets`, `maintenance_tickets` | tenant-owned, `location_id` | tenant + location |
| license state (`license.ts`, stored in `config`) | `plans` + tenant plan/overrides/status; license code removed | platform |

## 8. API and integration contracts

### 8.1 HTTP API

- Prefix all public endpoints with `/api/v1`; publish OpenAPI as a build artifact.
- Use resource-oriented routes and nouns: `GET /members`, `POST /bookings`, `POST /contracts/{id}/freezes`.
- All writes require authenticated identity, server-derived tenant context, schema validation, and appropriate idempotency/concurrency controls.
- Route families:
  - **tenant-authenticated** routes (`/api/v1/…`): tenant from the session;
  - **tenant-public** routes (`/api/v1/public/t/{slug}/…`): branding, plans, waiver, enrollment;
  - **platform** routes (`/api/v1/platform/…`): platform-user sessions only.
- Paginate collection endpoints with cursor pagination (`limit`, opaque `cursor`); cap page size; make sorting/filtering explicit and allowlisted.
- Use `application/problem+json` (RFC 9457) error bodies with stable `type`, `title`, `status`, `code`, `traceId`; never return stack traces or raw database/provider errors.
- Use consistent response semantics: `201` created, `202` accepted for asynchronous workflow, `204` successful no-content, `400` invalid input, `401` unauthenticated, `403` forbidden, `404` absent/out-of-scope, `409` state/concurrency conflict, `422` business-rule rejection, `429` rate limit.
- Enforce request body limits, content type, timeouts, CORS allowlist, security headers, and API rate limits at ingress and/or API middleware.
- Never trust a `tenant_id`, `location_id`, `member_id`, price, role, or eligibility result solely because the browser supplied it. A `location_id` from the client is accepted only after confirming it belongs to the context tenant.

### 8.2 Integrations

Wrap each external capability behind a typed port: `PaymentGateway`, `IdentityProvider`, `NotificationSender`, `WalletPassProvider`, `ObjectStore`, `AccessControlGateway`, `AggregatorClient`. Provider credentials that belong to a tenant (for example its own payment account in Phase 7) are stored per tenant and resolved from `TenantContext`. Each adapter must define timeout, retryability, idempotency, signature verification, data minimization, and health status.

Webhooks must verify provider signatures before processing, persist the provider event ID, deduplicate retries, and acknowledge only after durable acceptance. Do not retry permanent validation/authentication failures. External calls must not hold open user-facing database transactions. Use a circuit breaker only where it improves failure isolation; always expose degraded status instead of converting failures into success-shaped results.

Version public APIs and partner contracts. Use compatibility tests for webhook payloads and maintain an integration capability matrix per environment.

## 9. Authentication, authorization, and security

### 9.1 Identity and access control

- Use same-origin `HttpOnly`, `Secure`, `SameSite` session cookies; never persist bearer or access tokens in `localStorage`. If OIDC/SSO is added later, use Authorization Code + PKCE.
- A tenant user belongs to exactly one tenant, and the same email may exist in several tenants as separate accounts. Tenant sign-in happens under the tenant URL (`/t/{slug}`). Platform users sign in at `/platform` with separate accounts and sessions.
- Add MFA for platform users and tenant admins when an MFA mechanism is adopted. Support session revocation, including revoking every session of a tenant on suspension or offboarding.
- RBAC roles:
  - Platform: `platform-admin`, `platform-sales` (demo tenants only).
  - Tenant: `admin`, `staff`, `franchise-owner`, `member`.
  
  Roles are always evaluated within the tenant context, so a tenant `admin` has no power outside its tenant. Location-scoped staff permissions come later.
- Authorize every request at the use-case boundary. A user may access a member, booking, location, or ledger only within their tenant and role scope. Platform users cannot read tenant member data. Future support access must be granted by the tenant admin, time-limited, and audited.
- Protect state-changing cookie-authenticated requests against CSRF. Enforce session expiration and reauthentication for high-risk actions.
- Log authorization denials as security events without including submitted secrets or health answers.

### 9.2 Security controls

- TLS 1.2+ for every network boundary; encrypt database, backup, and object storage at rest with platform-managed keys.
- Secrets come from an environment-injected secret store or file; never commit `.env`, keys, tokens, or production data.
- Tenant isolation is a security control (§7.4). Cross-tenant access attempts are logged as security events, and any confirmed cross-tenant exposure is a Sev-1 incident.
- Apply least-privilege database accounts: a migration role, a tenant runtime role subject to RLS, and a platform role limited to platform tables plus provisioning and deletion. The application role may not update or delete audit or ledger tables.
- Apply per-tenant rate limits in addition to per-IP limits on public endpoints, to contain noisy or abusive tenants.
- Use dependency scanning, container scanning, SBOM, signed release artifacts, and a security patch policy.
- Rate-limit login, enrollment, referral, check-in, and externally callable endpoints. Add abuse protection and anti-automation controls for public flows.
- Validate uploads, escape output, use parameterized SQL, and avoid dynamic SQL from request fields.
- Threat-model tenant isolation (including slug enumeration, IDOR, and confused-deputy jobs), payment, member health data, wallet credentials, turnstile spoofing, and partner webhook workflows before their phase gate.

## 10. PII auditing and transactional audit

### 10.1 Separate records by purpose

1. **Operational logs:** Diagnostics, not a record of legal/business truth. Redact PII and never store secrets, PAN/CVV, access tokens, signatures, or PAR-Q answers.
2. **Security/access logs:** Authentication, authorization, privileged action, credential, and suspicious-access metadata.
3. **Audit trail:** Who did what to which business record, when, in which tenant and location, for what reason, and the result. Platform actions go to a separate platform audit log. Append-only and queryable for compliance/support.
4. **Business ledgers:** Payments, refunds, loyalty points, check-ins, usage/settlement, and inventory movements. Append-only facts with compensating entries rather than edits.

### 10.2 Audit event contract

Each `audit_event` should include:

```text
event_id, occurred_at, actor_type, actor_id, actor_role,
tenant_id, location_id, action, subject_type, subject_id, outcome,
reason_code, correlation_id, source (web/api/edge/job),
changed_fields, before_redacted, after_redacted, schema_version
```

- Capture create/update/status transition, waiver and contract acceptance, payment/refund/adjustment, plan changes, check-in overrides, tenant plan/seat/status changes, demo resets, role changes, exports, and sensitive record reads.
- Do not include full before/after values for health responses, credentials, payment tokens, government IDs, or free-text notes. Prefer field names and safe state summaries. For sensitive reads, record that the record was accessed, not its contents.
- Record actor identity from the authenticated server context, never from a body field.
- Write the audit row in the same database transaction as the business mutation. If required audit persistence fails, fail the business transaction; never report success without its audit record.
- Restrict update/delete via DB privileges and repository API. Export audit records to append-only/WORM storage when tamper-evidence or retention requires it. Include hash chaining or signed batch manifests if independent tamper detection is required. A tenant's own audit entries are included in its tenant export.
- Define configurable retention, legal hold, and authorized export. Audit entries can themselves contain personal identifiers and require access controls and retention policy.

### 10.3 PII access and change auditing

Inventory data by class: public, internal, personal, sensitive personal/health, payment reference, and security credential. Minimize fields, mask in staff views, restrict bulk export, and audit sensitive reads/exports. Access to PAR-Q or identity-verification evidence requires a dedicated permission and a documented operational purpose. Build data-subject export, correction, and deletion/anonymization workflows without erasing records legally required for contracts, financial statements, fraud controls, or safety investigations; document the retention/legal basis agreed with each tenant.

## 11. Transactional ledgers and financial correctness

- Represent invoice, payment attempt, refund, chargeback, credit, adjustment, inventory movement, points, and inter-studio usage as distinct immutable ledger events.
- Store amounts as integer minor units and currency; define rounding and tax behavior centrally per jurisdiction.
- Treat processor state as externally confirmed; webhook plus reconciliation establishes settlement. A timeout is **unknown/pending**, not failed or paid.
- Use idempotency keys and provider request references to prevent duplicate charges, refunds, promotions, redemptions, and payouts.
- Use a transactional outbox for follow-on notifications and workflows. Record every external request/response reference with redacted metadata and provider event IDs.
- Run daily reconciliation reports between internal invoice/payment/settlement data and provider reports. Differences create visible exceptions and must never be auto-corrected by silently changing ledger history.
- Corrections are compensating entries referencing the original event, actor, reason, and approval where required.
- Separate operational status from financial status: a membership cannot become `PAID` based only on a UI action; payment state follows verified processor events and policy.

## 12. Logging, monitoring, and operational observability

### 12.1 Logging framework and pattern

Use **Pino** for structured JSON logs in API and workers. One event per line; no ad-hoc `console.log` in production paths. Development may use a pretty transport, but production output remains machine-readable.

Required fields: `timestamp`, `level`, `service`, `version`, `environment`, `tenant_id` (or `platform` for control-plane requests), `request_id`/`trace_id`, `span_id` where available, `actor_id` only where justified and pseudonymized, `location_id` where appropriate, `route`, `method`, `status_code`, `duration_ms`, `error_code`, and `event`.

- Establish correlation context at HTTP entry and propagate it to jobs, outbox events, and external calls.
- Redact request/response bodies by default. Explicitly allowlist safe fields; never log authorization/cookie headers, payment data, PAR-Q, waiver signature payloads, or uploaded content.
- Use stable event names such as `booking.created`, `payment.webhook.accepted`, `access.decision.denied`; do not log full user messages as event names.
- Log errors once at the layer with enough context; preserve typed cause internally, return safe public errors.
- Configure platform log destinations, retention, rotation, and access controls. Log access is limited to platform operations staff, and logs must never contain member PII, so platform staff do not gain indirect access to tenant data.

### 12.2 Metrics and tracing

Instrument with OpenTelemetry and export to the platform's monitoring stack. Track per-tenant request volume and error rate (to detect noisy neighbors), request latency/error rate, DB pool/slow queries, job queue age/retries/dead letters, booking conflicts, payment reconciliation variance, edge sync lag, turnstile decision latency/offline duration, backup age, tenant counts by status, demo tenant count and expiry backlog, and release version. Avoid high-cardinality identifiers and PII labels.

Alert on operational symptoms (failed health check, queue backlog, backup missed, database capacity, edge cache nearing expiry, reconciliation exception), with platform-runbook links. The PRD's 99.95% availability and performance targets require production SLOs and measurement definitions; they are not guaranteed by the architecture alone.

## 13. Offline access and edge synchronization

The platform is remote from every studio, so the turnstile path must keep working when the platform or WAN is unreachable. It must satisfy the PRD's sub-300 ms decision and up-to-72-hour WAN-outage requirements.

1. An edge agent installed at a tenant location is registered to exactly one tenant and location and authenticates to the platform with a per-device credential. It receives signed, time-bounded entitlement snapshots for that tenant and location only and stores only the minimum token hash, status, expiry, and policy data required for verification in SQLite on encrypted local storage.
2. Encrypt the cache at rest; protect signing keys in hardware-backed storage where available. Use a vetted signature algorithm and key-rotation protocol selected in the access-control ADR. The application does not send raw member PII to the gate.
3. Each access credential is cryptographically verifiable, revocable, and rotatable. Scans produce a unique event ID, timestamp, controller ID, decision, and policy version.
4. During WAN outage, validate locally against cached signed entitlements and configured freshness limits; make the access/grace policy explicit to the tenant. Keep safety-critical egress behavior independent of membership state.
5. Queue check-ins and diagnostics locally; synchronize at-least-once and deduplicate by event ID. Resolve conflicts by preserving the event and recording the reconciliation outcome, never by dropping a scan silently.
6. Monitor snapshot age, queue depth, clock drift, and device health. Alert before the cache's offline window expires.

Define key rotation, compromised credential revocation, stolen-device response, clock rollback handling, and local data purge in the access-control threat model. Any fail-open/fail-closed policy beyond the PRD's stated graceful access behavior requires a documented tenant safety decision.

## 14. Frontend architecture and client behavior

- Use feature-based React modules, typed API clients, reusable accessible form controls, and a shared theme configuration for per-tenant branding.
- The SPA has three entry areas: the tenant app under `/t/{slug}` (member portal, enrollment, tenant staff/admin), the platform console under `/platform`, and a neutral landing/sign-in page. The tenant slug is part of the client route; the API never trusts it for authenticated requests.
- Keep server-owned state on the API; use a query/cache library only if adopted consistently, with explicit invalidation and error/loading/empty states.
- Validate for usability on client and repeat authoritative validation on server.
- Render permissions from API capabilities for user experience, but rely on API authorization for security.
- Keep session credentials out of browser storage; avoid persisting sensitive member data in IndexedDB/local storage.
- Local cache is a bounded convenience for non-sensitive, non-authoritative reads and demo mode. Offline write queues are allowed only for explicitly specified workflows with idempotency, conflict handling, user-visible pending state, and audited reconciliation.
- Accessibility target: WCAG 2.2 AA for member/staff critical flows; keyboard navigation, labels, contrast, focus handling, and screen-reader status messages.
- White-label assets/colors/fonts are validated configuration, not arbitrary executable code.

## 15. Background workflows and domain events

Use durable jobs with retry policies, exponential backoff with jitter, maximum attempts, dead-letter visibility, and operator replay procedures. Every handler must be safe to execute more than once.

Examples:

- Enrollment completion → verified payment event → activate contract → provision wallet pass → send welcome communication.
- Billing anchor date → create invoice → request processor charge → process verified webhook → update payment status or begin dunning.
- Freeze end/reminder, scheduled downgrade, cancellation effective date, and dunning retries.
- Schedule generation, cancellation cutoff, waitlist offer expiry/cascade, no-show assessment.
- Maintenance SLA escalation, preventive maintenance generation, sanitation reminders.
- Loyalty/streak calculation and expiration, referral attribution and reward issuance.
- Usage settlement batch, dispute window, provider payout, and reconciliation.
- Backup verification, demo tenant expiry and purge, tenant offboarding deletion after the retention window, and diagnostic bundle generation.

All scheduled jobs that touch tenant data run per tenant with an explicit `TenantContext`. A job never runs a single query that spans tenants, except platform jobs on platform tables.

Persist job/outbox status, attempts, last error code, next-attempt timestamp, and correlation ID. Alert on poison jobs; do not silently discard terminal failures.

## 16. Naming and coding standards

### 16.1 Naming conventions

| Artifact | Convention | Example |
|---|---|---|
| TypeScript files | `kebab-case.ts` for modules/utilities; React components `PascalCase.tsx` | `book-class.ts`, `MemberProfile.tsx` |
| Classes/types/interfaces | `PascalCase`; interfaces describe contracts, avoid `I` prefix | `BookClass`, `PaymentGateway` |
| Functions/variables | `camelCase`, verb-first for operations | `createBooking`, `waitlistPosition` |
| Constants | `UPPER_SNAKE_CASE` only for true module-level constants | `MAX_PAGE_SIZE` |
| Database | `snake_case`, plural tables, explicit foreign-key names | `membership_contracts`, `tenant_id` |
| API | plural resource nouns, lowercase kebab only where needed | `/api/v1/membership-contracts` |
| Events/jobs | `domain.past_tense` event names, action-oriented handler names | `booking.created`, `promote-waitlist-entry` |
| Tests | mirror subject and behavior | `book-class.test.ts`, `booking.capacity.spec.ts` |
| Environment variables | `UPPER_SNAKE_CASE`, validated at startup | `DATABASE_URL`, `OIDC_ISSUER_URL` |

### 16.2 TypeScript and implementation rules

- Enable `strict`, `noImplicitOverride`, `noUncheckedIndexedAccess` where practical, and type-check both app and tests.
- Avoid `any`, unchecked casts, non-null assertions, and broad `catch` blocks. Narrow unknown errors and map known failures explicitly.
- Do not return success-shaped fallbacks when a server mutation failed. Surface safe actionable errors and preserve failure state.
- Keep functions focused; business logic has no HTTP/database imports. Prefer explicit DTOs at boundaries over leaking persistence rows.
- Use async/await and typed results/errors; never ignore rejected promises.
- Validate environment configuration once during startup; fail fast with a redacted, actionable configuration error.
- Keep comments for non-obvious invariants and security-sensitive behavior, not to narrate code.
- Use formatter/linter consistently, no committed generated build output unless release process requires it.

### 16.3 Error taxonomy

Use typed domain/application errors (`NotFound`, `Forbidden`, `Conflict`, `Validation`, `DependencyUnavailable`, `InvariantViolation`). Translate these at the HTTP boundary to stable codes and safe messages. Unexpected errors are logged with trace context and returned as generic `500`; database/provider internals never reach clients.

## 17. Testing and quality gates

1. **Unit tests:** Domain policies, state transitions, price/entitlement calculation, plan-feature, seat-cap and suspension policies, date/time edge cases, and redaction.
2. **Application tests:** Use cases with the in-memory adapter or fake ports; assert authorization, tenant scoping, transactions, idempotency, audit, and emitted outbox events.
3. **Repository contract tests:** One shared suite run against every persistence adapter (in-memory and PostgreSQL). It covers semantics, per-tenant uniqueness, tenant isolation, concurrency guarantees, and rollback (§5.1).
4. **Database integration tests:** Real PostgreSQL in CI; verify migrations, constraints, RLS policies (queries under a different `app.tenant_id` see nothing), transaction rollback, exclusion constraints, locking, and concurrent booking/waitlist/seat behavior.
5. **API contract tests:** OpenAPI compatibility, payment and aggregator webhooks, notification and wallet adapters.
6. **End-to-end tests:** Tenant onboarding and invite, demo tenant create/reset/expire, enrollment, freeze/upgrade/cancel, capacity/waitlist, check-in, maintenance tickets, loyalty redemption, seat cap, and tenant suspension behavior.
7. **Resilience tests:** Payment timeout/duplicate webhook, job replay, database failover, edge WAN outage up to 72 hours, clock drift, backup restore, and release rollback.
8. **Security tests:** Cross-tenant isolation suite (every tenant-scoped endpoint; platform-vs-tenant session separation; sales cannot touch real tenants), authz boundaries, CSRF, rate limits, secret/PII log assertions, upload validation, dependency/container scans.

CI required checks: formatting/lint, typecheck, unit and focused integration tests, repository contract suite (all adapters), cross-tenant isolation suite, migration validation, build, dependency/security scan, container build, SBOM, and deployment smoke test. The roadmap's target is <10-minute CI feedback for the foundation pipeline; longer resilience/performance suites may run as separate required release gates.

## 18. Deployment, configuration, backup, and release

- Configuration is injected at runtime; keep secrets separate from ordinary feature/config values. Validate all required values at startup.
- Publish OCI images by semantic version and immutable digest; sign release artifacts and provide SBOM/changelog/migration notes.
- Support readiness/liveness endpoints separately. Readiness includes database/migration compatibility; liveness must not create restart loops for transient provider outages.
- Run database migrations as a controlled release step using a migration principal, not concurrently from every API replica. Prefer expand/contract migrations for rolling updates.
- The vendor releases continuously. Before any destructive migration, take and verify a backup, and block the release on a failed backup unless an authorized operator overrides it with a recorded reason.
- Back up the shared database (daily snapshots plus point-in-time recovery), configuration, encryption-key recovery metadata, and object storage, to the platform RPO/RTO (default RPO ≤ 24 hours, RTO ≤ 4 hours). Regularly test restores. A whole-database restore affects every tenant; single-tenant recovery uses that tenant's export.
- Rollback includes the application image and schema compatibility; irreversible migrations need a forward-fix or restore plan. A database snapshot alone is not an adequate rollback design.
- Tenant export is per tenant, versioned, documented, encrypted in transit, and includes members, contracts, bookings, financial/loyalty/network ledgers, maintenance history, and the tenant's audit entries. Tenant deletion removes all tenant-owned rows and objects and is verified by the isolation and contract suites.
- Tenant diagnostics return only that tenant's aggregate status. Platform diagnostics (versions, health, queue and backup status) are available only to platform-admin.
- Tenant suspension may restrict tenant administrative writes, but cannot block member access, check-in, or safety-critical workflows.

## 19. Phased engineering implementation

| Roadmap phase | Architecture deliverables |
|---|---|
| 0 — Foundation | Modular monolith skeleton; PostgreSQL migrations/repositories; studio/user identity model; OIDC/RBAC; containerized local stack; validated configuration; request IDs, Pino, basic OTel; CI and initial security model. |
| 1 — Enrollment | Member/application/waiver/PAR-Q data classes; payment hosted fields/provider adapter; audit/outbox; contract signature evidence and wallet workflow; private object storage. |
| 2 — Lifecycle & billing | Contract state machine, invoices/payments/immutable ledger, idempotent webhooks, dunning scheduler, reconciliation, freeze/upgrade/cancellation policies. |
| 3 — Offerings | Schedule and resource constraints in PostgreSQL; transaction-safe booking and waitlist; inventory and revenue ledger. |
| 4 — Facilities & IoT | Asset/ticket/inspection modules, device adapter, edge access cache, signed credential protocol, offline sync and outage drills. |
| 5 — Network & perks | Usage/loyalty ledgers, settlement workflow, partner integration contracts, opt-in cross-tenant network agreements, referral abuse controls. |
| 6 — SaaS platform | 6.0 test harness/CI → 6.1 repository ports (NeDB adapter, no behavior change) → 6.2 PostgreSQL adapter + in-memory adapter + contract suite → 6.3 tenants/locations, tenant context, RLS, isolation suite → 6.4 platform console, onboarding, plans/seats, suspension → 6.5 demo tenant factory → 6.6 SaaS ops (logging, PITR, tenant export/delete) and removal of license/installer/air-gapped code. |
| 7 — Payments | Platform subscription billing of tenants; per-tenant member billing via processor adapters; ledgers, webhooks, reconciliation. |

Phase gates from the roadmap remain authoritative. Cross-cutting security, data privacy, operational KPI instrumentation, documentation, and pilot feedback are required in every phase, not deferred to Phase 6.

## 20. Decisions and requirements to close before implementation

The PRDs are broad and contain decisions that affect data model, legal risk, or deployment. Record an ADR or product decision before implementing each:

1. Initial production scope by phase and which PRD features are explicitly deferred.
2. MFA policy for platform users and tenant admins, password reset/account recovery without an email provider, and if/when to add SSO.
3. Payment processor, supported currencies/taxes, ACH mandate handling, refunds, chargebacks, and financial retention.
4. Exact PII/health-data classifications, retention/deletion rules, legal basis, and jurisdiction-specific compliance obligations.
5. Studio timezone/DST rules, billing anchor proration, cancellation, freeze exceptions, and monetary rounding.
6. Waitlist tie-break/ranking, overbooking behavior, booking race handling, late-cancel/no-show penalties, and edge offline policy.
7. Member credential token format, cryptographic algorithms/key ownership/rotation, revocation SLA, and stale-cache policy for 72-hour outages.
8. Location-level staff scoping, settlement currencies/tax treatment, disputes, and the cross-tenant network agreement and data-sharing contract.
9. Tenant suspension grace and offboarding retention windows, demo expiry/purge windows, plan seat counts, and platform support access to tenant data (see Pillar 8 §9).
10. Hosting provider and region, supported PostgreSQL version, managed vs. self-operated PostgreSQL, object-store choice, and capacity sizing for the shared database.
11. Availability/SLO measurement window, exclusions, alert ownership, recovery tests, and support bundle retention.
12. Accessibility conformance, supported browsers/devices, and mobile-app versus responsive-web scope.

Until resolved, implement only behind isolated policy/configuration boundaries and do not infer legally binding behavior from examples in the PRDs.

## 21. Current prototype gaps and migration guidance

The present scaffold is a single-studio application. Since milestone 6.1 (2026-12-15), route handlers, services, and jobs reach storage only through repository ports, with one default tenant; since 6.2 (2026-12-16) the store is PostgreSQL. Follow the Phase 6 milestone order, so that every step is verifiable against the previous one:

1. **6.0:** API test suite and CI before changing persistence.
2. **6.1 (done 2026-12-15):** Introduce repository ports with `TenantContext` signatures and move all NeDB calls behind a NeDB adapter, with no behavior change. A pragmatic transitional layout inside the current `api/src` is acceptable. It does not need to be the full module layout of §4.1 at once. As built:
   - `application/persistence.ts`: the ports (one repository per collection), the `UnitOfWork`, and a registry the composition root fills. It is one module rather than an `application/ports/` folder because it must also carry runtime code: a module with only types is never loaded, and the coverage gate then reports it as uncovered.
   - `application/tenancy.ts`: `TenantContext` and `DEFAULT_TENANT_ID`.
   - `infrastructure/persistence/nedb/`: the adapter. It refuses any tenant but the default one. Its unit of work serializes but cannot roll back, so multi-record writes keep compensating steps until NeDB is retired.
   - `server.ts`: the composition root.
   - `application/data-setup.ts`: seeding and the demo reset, through the ports.
3. **6.2:** Add the PostgreSQL and in-memory adapters and the shared contract suite; switch the runtime to PostgreSQL; retire NeDB and `database/data/`. The current `database/schema.sql` is illustrative only; replace it with adapter-owned migrations. Built in three steps:
   - **Done 2026-12-16:** `infrastructure/persistence/memory/`, the in-memory adapter. It holds any number of tenants, copies records in and out, and rolls a failed unit of work back through an undo journal. The shared contract suite is `api/test/contract/repository-contract.ts`; it runs on the in-memory and NeDB adapters, with flags for rollback and multi-tenancy (NeDB has neither, so it is instead checked to refuse other tenants).
   - **Done 2026-12-16:** `infrastructure/persistence/postgres/`, the PostgreSQL adapter (driver `pg`), passing the same suite plus its own tests. As built: one table per collection (§7.5 names: `tenant_users`, `tenant_sessions`, `tenant_settings`; `studios` until 6.3; `deployment_settings` for the retired license until 6.6). Each record is stored whole in a `data jsonb` column, with the key columns generated from it, so the JSONB document stays the single source of truth while keys and unique constraints are real columns. Every tenant-owned table starts with `tenant_id uuid` and its unique keys are per tenant; 6.3 adds the `tenants` table, foreign keys, and RLS. Migrations are SQL kept in `migrations.ts`, so they ship in the compiled adapter; `init()` applies the pending ones in one transaction under an advisory lock. A unit of work is a transaction serialized per tenant by `pg_advisory_xact_lock`. Tests get PostgreSQL from Docker (the test launcher) or `TEST_DATABASE_URL`; CI uses a service container.
   - **Done 2026-12-16:** PostgreSQL is the runtime store and NeDB is retired. The composition root reads `DATABASE_URL` (required) and `DATABASE_SCHEMA` (default `public`); `npm start` starts a local PostgreSQL container and `compose.local.yaml` has a `db` service. The repositories find the current unit of work through `AsyncLocalStorage`, so a unit of work passes the same repository objects to its work and stray `repositories()` calls inside it join the transaction instead of waiting on it; a nested unit of work is rejected. The advisory lock key includes the schema. The enrollment's compensating deletes were removed (the transaction undoes them).
   - **Done 2026-12-18:** class booking, cancellation with its waitlist promotion, and waitlist join/leave run in units of work; a refused step throws inside the work so its writes roll back. No manual compensations remain.
4. **6.3:** Multi-tenancy, in five steps:
   - **(a) Done 2026-12-18:** the `tenants` table and the platform `TenantRepository` (no `TenantContext`; metadata only). Migration 2 gives the rows that already exist a tenant (the default tenant, slug `studio`) and then adds a foreign key from every tenant-owned table to `tenants`; the in-memory adapter refuses writes for a tenant that does not exist, and the contract suite tests both. Startup creates the default tenant; the lifecycle job runs once per tenant, and a failing tenant does not stop the others.
   - **(b)** Row-level security: `ENABLE` and `FORCE ROW LEVEL SECURITY` with a policy on `app.tenant_id` on every tenant-owned table. A migration creates a `NOLOGIN` role that owns nothing and lacks `BYPASSRLS`, and every pooled connection switches to it with `SET ROLE`, so one `DATABASE_URL` keeps working and RLS applies even when that URL is a superuser (decided 2026-12-18). Each unit of work starts with `SET LOCAL app.tenant_id`; queries outside a unit of work set it for their own short transaction. RLS gets its own tests.
   - **(c)** Locations and the studio split: a tenant-owned `locations` table; the studio record becomes tenant + first location + tenant settings; `location_id` on classes, assets, and tickets.
   - **(d)** Tenant resolution over HTTP: the session carries its tenant; public endpoints move under `/api/public/t/{slug}/…`; today's unprefixed public endpoints stay as aliases for the default tenant until 6.5 (decided 2026-12-18), so the 6.0 suite keeps passing unchanged; the UI lives at `/t/{slug}` and `/` redirects to the default tenant (decided 2026-12-18). Branding, configuration, and caps become per tenant.
   - **(e)** The cross-tenant isolation suite: every tenant-scoped endpoint, two tenants, 404 for the other tenant's records, both with RLS on and with application filtering only.
5. **6.4–6.6:** As in the roadmap.

Other prototype gaps to close along the way:

- Request validation, safe API errors, per-tenant rate limits, and secret/config validation.
- Replace class `spotsLeft` read-modify-write with transactional booking records and database-enforced capacity constraints.
- Remove silent browser-local mutation fallback from production mode; only enable explicit demo behavior behind a build/runtime flag with non-production sample data.
- Add transactional audit/outbox, idempotency, financial ledgers, and webhook verification before billing and cross-system workflows.
- Replace `console` logging with Pino and add redaction/correlation; do not log request bodies or health data.
- Add integration tests using PostgreSQL and security/tenant-isolation tests before adopting prototype endpoints as contracts.
- Normalize the frontend/API domain vocabulary and create a generated or shared, versioned API contract rather than duplicating independently evolving types.

## 22. Reference product requirements

- [Master PRD and global NFRs](../product%20requirement/README.md)
- [Pillar 1 — Maintenance and facility operations](../product%20requirement/01_gym_studio_maintenance.md)
- [Pillar 2 — Offerings, scheduling, and retail](../product%20requirement/02_gym_studio_offerings.md)
- [Pillar 3 — Enrollment and onboarding](../product%20requirement/03_members_enrollment.md)
- [Pillar 4 — Membership lifecycle and billing](../product%20requirement/04_membership_maintenance.md)
- [Pillar 5 — Cross-gym collaboration](../product%20requirement/05_across_gym_collaboration.md)
- [Pillar 6 — Benefits, loyalty, and perks](../product%20requirement/06_members_benefits_and_perks.md)
- [Implementation roadmap](../product%20requirement/07_iterative_implementation_roadmap.md)
- [Pillar 8 — SaaS platform and multi-tenancy](../product%20requirement/08_saas_platform_multitenancy.md)

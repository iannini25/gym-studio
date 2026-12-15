# Iterative Implementation Roadmap & Product Build Plan (Phase 0 – Phase 7)

**Document Version:** 3.0.0 (2026-12-14: Phase 6 re-scoped from customer-deployed productization to multi-tenant SaaS)  
**Scope:** Phase-by-phase delivery plan spanning all six operational pillars (Maintenance, Offerings, Enrollment, Membership Maintenance, Cross-Gym Collaboration, Benefits & Perks) plus the platform pillar (SaaS Platform, Multi-Tenancy, Tenant Onboarding & Sales Demo)  
**Owner:** Senior Product Owner, in collaboration with Engineering Leads & Delivery Managers  
**Methodology:** Agile, 2-week sprints, phase gates reviewed by a cross-functional steering committee (Product, Engineering, Operations, Finance, Sales/GTM)  
**Commercial Context:** This platform is operated by the vendor as a **multi-tenant SaaS**. Each studio business is a tenant (a customer) on one shared platform and one shared PostgreSQL database, and each tenant sees only its own data. Tenants receive seats (staff accounts) to run the platform themselves. The sales team can create unlimited, expiring demo tenants. See [`08_saas_platform_multitenancy.md`](./08_saas_platform_multitenancy.md). The earlier "sold and self-hosted by each customer" model (offline license files, customer installer, air-gapped bundles) is **retired**. Payment processing remains deliberately deferred to the final Phase 7, which now includes the platform billing tenants for plans and seats as well as tenants billing their members.

---

## 1. Delivery Philosophy

The platform is built **iteratively, not big-bang**: each phase ships a usable increment validated with real studio operators before the next phase begins. Foundational data models land first, followed by enrollment and non-payment membership lifecycle work, studio operations, and network-effect features. The multi-tenant SaaS platform (tenant isolation, PostgreSQL behind repository interfaces, tenant onboarding, seats, and demo tenants) follows. Processor-backed payment flows and related settlement work are the final implementation phase.

```mermaid
gantt
    title Gym Studio Enterprise Platform — Phased Roadmap
    dateFormat  YYYY-MM-DD
    axisFormat  %b %Y
    section Phase 0
    Foundations, Core Data Model & Infra-Agnostic Baseline :p0, 2026-10-05, 4w
    section Phase 1
    Enrollment & Digital Membership    :p1, after p0, 6w
    section Phase 2
    Membership Lifecycle & Billing     :p2, after p1, 6w
    section Phase 3
    Offerings, Scheduling & Retail     :p3, after p2, 8w
    section Phase 4
    Facility Maintenance & IoT         :p4, after p3, 6w
    section Phase 5
    Cross-Gym Network & Perks Ecosystem:p5, after p4, 8w
    section Phase 6
    SaaS Platform, Multi-Tenancy & Demo Tenants :p6, after p5, 8w
    section Phase 7
    Payment Processing & Automated Billing (final phase) :p7, after p6, 8w
```

---

## 2. Phase 0: Foundations, Core Data Model & Infra-Agnostic Baseline (4 Weeks)

**Goal:** Establish the shared technical foundation every other pillar depends on — without this, no pillar can be built safely in parallel later. Critically, this phase also establishes a portable, containerized baseline from day one. This is so the vendor's SaaS hosting is not locked into one cloud provider's proprietary services.

> **Retrospective note (2026-12-14):** Phase 0 was not formally tracked. Its CI and test-pipeline exit criterion is still open and is now delivered as Phase 6 milestone 6.0. Its "studio-scoped" data model is superseded by the tenant/location model in Phase 6 milestone 6.3.

### Scope:
- Core domain models: `Studio`, `Member`, `User/Role (RBAC)`, `Asset` (stub), `Offering` (stub).
- Authentication & authorization (member, staff, admin, franchise-owner roles).
- Base API gateway, database schema migrations, CI/CD pipeline, and environment provisioning (dev/staging/prod).
- Observability baseline: structured logging, error tracking, uptime monitoring.
- Design system / UI component library (glassmorphism theme per existing `ui/` scaffold).
- **Portable container baseline:** containerize every service from the first commit, with no code that hard-depends on a single cloud provider's proprietary service. Establish the configuration-as-code pattern (environment variables and secrets, not hardcoded endpoints) that SaaS environments (dev/staging/production) are built on.

### Dependencies: None (first phase).

### Exit Criteria (Phase Gate):
- A studio admin can log in and view an empty but correctly modeled studio record.
- CI pipeline runs lint/test/build on every commit with < 10-minute feedback loop.
- Security review sign-off on auth/RBAC design before any payment or PII data flows are introduced.
- The full stack runs identically via `docker compose up` on a clean machine with no hardcoded cloud-provider dependency — proving the infra-agnostic baseline before any domain-specific feature work begins.

---

## 3. Phase 1: Members Enrollment & Digital Membership (6 Weeks)

**Goal:** Ship the highest-leverage conversion surface first — a working, revenue-capable sign-up flow — so studios can begin onboarding real paying members as early as possible.

### Scope (maps to Pillar 3):
- Plan catalog + pricing engine (Epic 3.2).
- Digital waiver + PAR-Q e-signature capture (Epic 3.3).
- Plan selection and contract e-signature evidence (no payment method collection or charge).
- Basic admin member directory (search/filter/create/edit) — already partially reflected in the existing `ui`/`api` scaffold's Members module.

### Dependencies: Phase 0 data model and auth.

### Exit Criteria:
- End-to-end digital enrollment completes in under 3 minutes in usability testing.
- Enrollment creates a pending member account without collecting payment data or granting paid access before studio activation.
- First pilot studio successfully enrolls ≥ 25 real members through the new flow.

> **Deferred payment scope:** Processor tokenization, recurring charges, Apple/Google Wallet passes, and payment-dependent enrollment activation move to Phase 7, the final phase.

---

## 4. Phase 2: Membership Lifecycle (Non-Payment Scope)

**Goal:** Give members transparent self-service control over access and plan intent without pretending that the application processes payments.

### Scope (maps to Pillar 4):
- Self-service access pause and scheduled automatic resume; enforce the 14-day minimum and 90-day annual allowance and show a three-day in-app resume reminder (Epic 4.2, without billing suspension or external messaging).
- Schedule upgrades and downgrades for the next term, and allow members to revoke an unsatisfied plan change (Epic 4.3, without mid-cycle proration).
- End-of-current-term cancellation with a structured exit reason, reason-based retention pause/downgrade offers, and auditable acceptance outcomes (Epic 4.4).
- Member lifecycle state reconciliation and operational metrics for pause utilization, retention-offer acceptance, and scheduled cancellations.

### Dependencies: Phase 1 member identity, membership records, and the in-app QR access pass. No payment processor or external wallet integration is required for this limited scope.

### Exit Criteria:
- A valid pause blocks access on its start date and restores it automatically on its resume date; invalid dates and allowance overruns are rejected.
- Members see an in-app reminder during the three days before a scheduled pause ends; external email/SMS delivery is not part of this phase.
- A plan change is scheduled for the next term and can be cancelled before it takes effect; no tier or price changes early.
- Cancellation retains access through the recorded membership end date, captures a structured reason, and records whether a retention offer was accepted.
- The application clearly identifies all amounts as plan values only and does not claim to collect or process payment.

> **Deferred payment scope:** Recurring billing, processor-backed dunning, mid-cycle proration, payment reconciliation, family/corporate billing, and wallet-pass synchronization are moved to Phase 7. The in-app QR pass remains the access credential until then.

---

## 5. Phase 3: Studio Offerings, Scheduling & Retail (8 Weeks)

**Goal:** Unlock the ancillary revenue and engagement surfaces (classes, PT, recovery, pro-shop) that justify premium tiers and drive daily app engagement, now that the member base and billing engine are stable.

### Scope (maps to Pillar 2):
- Offering catalog builder + recurring schedule templates (Epic 2.1).
- Instructor roster & substitute workflow (Epic 2.2).
- Booking + smart waitlist engine (Epic 2.3).
- Recovery suite granular time-slice booking (Epic 2.4).
- Pro-shop catalog and PT package session-credit tracking (Epic 2.5); payment-taking POS and transaction reconciliation move to Phase 7.

### Dependencies: Phase 1 member identity, Phase 2 tier entitlements (for eligibility gating of premium offerings).

### Exit Criteria:
- Pilot studio achieves ≥ 70% class fill rate within the first month of launch (ramping toward the ≥ 85% platform target).
- Zero double-booking incidents across resource/zone locking in a 4-week production burn-in.
- Class bookings and PT/package entitlements are recorded correctly; money collection and revenue reconciliation remain deferred.

---

## 6. Phase 4: Facility Maintenance & IoT Operations (6 Weeks)

**Goal:** Close the operational loop with asset tracking, preventive maintenance, and smart turnstile hardware integration — deliberately sequenced after member-facing pillars so hardware/IoT procurement and integration timelines (which are typically the longest lead-time items) run in parallel with Phases 1–3 while software catches up.

### Scope (maps to Pillar 1):
- Asset lifecycle registry + QR tagging (Epic 1.1).
- Preventive maintenance engine + digital inspection checklists (Epic 1.2).
- Incident management & work order/vendor dispatch (Epic 1.3).
- Hygiene/sanitation logs + air quality telemetry (Epic 1.4).
- Smart turnstile hardware health, offline access cache, anti-tailgating (Epic 1.5).

> **Parallel Track Note:** Hardware procurement (turnstile controllers, IoT sensors, QR label printers) and vendor integration contracts should begin during Phase 1–2, since physical installation lead times (4–8 weeks) otherwise become the critical path.

### Dependencies: Phase 0 asset data model stub; Phase 1 in-app signed QR access token (wallet pass issuance is deferred to Phase 7).

### Exit Criteria:
- Turnstile access-control decisions resolve in < 300ms with verified 72-hour offline resilience in a controlled outage drill.
- MTTR for simulated equipment incidents measured at ≤ 48 hours in pilot studio operations.

---

## 7. Phase 5: Cross-Gym Network & Benefits/Perks Ecosystem (8 Weeks)

**Goal:** Layer in network-effect features once there are multiple live studios and an engaged member base large enough to make roaming and a merchant marketplace meaningful rather than empty shells.

### Scope (maps to Pillars 5 & 6):
- Partner network registry + reciprocity rule configuration (Epic 5.1).
- Universal gym passport cross-studio access verification (Epic 5.2).
- Usage ledger (Epic 5.3); automated settlement and payouts are deferred to Phase 7.
- Aggregator (ClassPass/Wellhub) two-way booking sync (Epic 5.4).
- Workout streak/milestone gamification + loyalty points ledger (Epic 6.1, 6.2).
- Local merchant perks marketplace (Epic 6.3).
- Referral engine (Epic 6.4).
- Wellness insurance/HSA credit integration (Epic 6.5) — treated as a fast-follow sub-phase given its dependency on external payer integrations with longer, less predictable timelines.

### Dependencies: At least 2+ live studios on the platform (Phases 0–4 complete) to validate roaming and usage records; a critical mass of active members to attract merchant marketplace partners.

### Exit Criteria:
- First two network studios complete a live reciprocal roaming pilot with usage recorded accurately; payment settlement remains deferred.
- ≥ 10 local merchant partners onboarded in the pilot metro market within the phase window.
- Referral engine demonstrably attributes ≥ 10% of new sign-ups in the pilot cohort.

> **SaaS note (2026-12-14):** Roaming between the locations of one tenant is native after Phase 6. Roaming between different tenants is an explicit, mutually agreed, opt-in feature that exchanges only minimal entitlement data. It is built after Phase 6 (see `05_across_gym_collaboration.md`). The current Phase 5 implementation is a display-only first slice: static partner, perk, and loyalty data on the studio record.

---

## 8. Phase 6: SaaS Platform, Multi-Tenancy & Demo Tenants (8 Weeks)

**Goal:** Turn the single-studio application into a multi-tenant SaaS platform. Studio businesses (tenants) share one platform and one PostgreSQL database, each sees only its own data, each runs the platform with its own seats, and sales can create unlimited demo studios. Payment-enabled commercial go-live remains gated on Phase 7.

> **Re-scope note (2026-12-14):** Phase 6 was originally "Productization, Licensing & Customer-Deployable Readiness" for a self-hosted product. That model is retired. The already-built offline license, customer installer, air-gapped bundle, and NeDB backup tooling are superseded and removed in milestone 6.6. Their useful behaviors carry forward: graceful degradation becomes tenant suspension, member/studio caps become plan limits, and export, diagnostics, and branding become tenant-scoped. See [`08_saas_platform_multitenancy.md`](./08_saas_platform_multitenancy.md) §8.

### Scope (maps to Pillar 8, v2.0.0):
Delivered as ordered milestones. Each milestone is one or more implementation sessions and ends with a green build, lint, and test run.

| # | Milestone | Scope | Done when |
|---|---|---|---|
| 6.0 | **Test harness & CI** | Add a test runner and an API integration/smoke suite that starts the API against a throwaway data store. Cover: auth and CSRF, enrollment and member cap, lifecycle (pause, plan change, cancel), booking and waitlist, facility tickets, the restricted-admin drill (admin writes denied; check-in, access verify, and facility allowed), export. Add a CI workflow running build, lint, and tests on every push. | The suite passes on the current NeDB code in CI. It is the parity baseline for 6.1–6.3. |
| 6.1 | **Repository ports (decoupling)** | Define repository interfaces (ports) for every collection in the application layer. Every tenant-owned method takes a `TenantContext`; a single default tenant exists for now. Add a unit-of-work/transaction port. Move **all** data access out of routes and services into a NeDB adapter behind those ports. No behavior change. | No route, service, or job imports the database driver. The 6.0 suite passes unchanged. |
| 6.2 | **PostgreSQL adapter** | PostgreSQL adapter implementing every port, with versioned SQL migrations and a local PostgreSQL container for development. Add an in-memory adapter for fast tests. Write one shared repository contract test suite (including concurrency tests for capacity, seat, and waitlist guarantees) and run it against every adapter. PostgreSQL becomes the runtime store; the NeDB adapter and `database/data/` are retired. Seeds load into PostgreSQL. | The contract suite passes on the PostgreSQL and in-memory adapters, and the 6.0 suite passes against PostgreSQL. |
| 6.3 | **Multi-tenancy** | Add `tenants`, `locations`, and `tenant_settings`, with `tenant_id` (and `location_id` where location-scoped) on every tenant-owned table, composite foreign keys, and per-tenant unique keys. Tenant context comes from the session; public endpoints take the slug (`/api/public/t/{slug}/…`, UI `/t/{slug}`). Add PostgreSQL row-level security with a non-owner runtime role. Branding, config, caps, and lifecycle reconciliation become per tenant. Write the cross-tenant isolation test suite. Convert the existing studio into the first tenant and location. | The isolation suite proves for every tenant-scoped endpoint that tenant B cannot list, read, update, or delete tenant A data (404). It holds both with RLS on and with application filtering only. |
| 6.4 | **Platform console, onboarding, plans & seats** | Add platform users and roles (`platform-admin`, `platform-sales`) with separate sign-in and the `PLATFORM_ADMIN_*` bootstrap. Platform console UI. Tenant onboarding with an invite link for the first tenant admin. Plans with seat, location, and member limits and feature flags (replacing license SKUs); serialized seat reservation. Tenant lifecycle (`active`, `suspended`, `offboarding`, `deleted`) with suspension degradation (replacing license expiry). Platform audit log. | A new studio is onboarded by a platform-admin and its owner signs in, with no engineering help. The seat cap is enforced under concurrency. The suspension drill keeps member access while blocking admin writes. |
| 6.5 | **Demo tenant factory** | Versioned demo templates from `database/seeds/`. Sales users can create, list, extend, reset, and delete demo tenants and regenerate credentials. A demo banner. Expiry plus a scheduled purge job. Demo tenants are excluded from metrics. The global `/api/seed/reset` is removed. | A sales user creates a working demo in ≤ 2 minutes. Ten concurrent demos stay isolated. Expired demos are blocked and purged. Sales cannot access real tenants. |
| 6.6 | **SaaS operations & retirement** | Structured logging with `tenant_id` and request id; per-tenant rate limits. Per-tenant export (versioned) and hard delete. PostgreSQL backup/PITR and a tested restore runbook. Container deployment reference for the vendor's own hosting (API, worker, UI, PostgreSQL). Remove license code, routes, and scripts, the installer, air-gapped bundles, and the NeDB maintenance scripts, and update the docs. | Restore drill completed. Tenant export and delete verified, including against the isolation suite. No self-hosted or licensing code remains. |

### Dependencies:
- The Phases 1–5 feature set as it stands today. Its thin Phase 3–5 slices are migrated as they are; their depth is built afterwards (§8.1).
- Platform-owner decisions in `08_saas_platform_multitenancy.md` §9. Implementation may proceed on the recommended defaults.
- Docker (or another container runtime) is required for the local PostgreSQL in 6.2 onward. Alternatively, a reachable PostgreSQL instance can be provided via `DATABASE_URL`.

### Exit Criteria:
- The cross-tenant isolation suite passes in CI for every tenant-scoped endpoint, and an independent security review of tenant isolation (application layer and RLS) has no open Critical/High findings.
- A new paying studio is onboarded end to end (platform-admin create → owner sign-in → branding and plans configured → staff invited within the seat limit) in ≤ 30 minutes by someone outside the core engineering team.
- Sales signs off that a demo tenant can be created in ≤ 2 minutes, reset, and expired without engineering help.
- The suspension drill confirms member access and check-in continue while tenant administrative writes are restricted, and the restriction lifts on reactivation.
- Repository decoupling is demonstrated: the shared contract test suite passes on at least two adapters (PostgreSQL and in-memory), and no business logic imports a database driver.
- A backup restore drill and a per-tenant export/delete drill are completed and documented.

> **Go-live gate:** Passing Phase 6 authorizes onboarding pilot tenants without payment processing. Platform billing is manual until Phase 7. Before the first paying tenant stores real member data, the legal prerequisites in Pillar 8 §9 (DPA, terms, privacy policy, retention) must be in place.

### 8.1 Feature-depth backlog after Phase 6 (tenant-aware)
The Phase 3–5 implementations are first slices. The following gaps against Pillars 1, 2, 5, and 6 are built after Phase 6 and before Phase 7, prioritized by pilot-tenant feedback. All of them must be built on tenant-aware repositories:
1. **Offerings (Pillar 2):** admin create and edit of classes and offerings, recurring schedule templates, instructors, room/zone double-booking prevention enforced in the database, recovery-suite time-slice booking, PT session credits, no-show policy.
2. **Facilities (Pillar 1):** asset create and edit, preventive maintenance schedules and checklists, response-time escalation, hygiene logs.
3. **Loyalty and perks (Pillar 6):** points ledger driven by check-ins, referral codes, perk coupon redemption, replacing the static studio JSON.
4. **Network (Pillar 5):** reciprocity rules and a usage ledger across a tenant's locations, then opt-in cross-tenant agreements.
5. **Location scoping:** restrict staff to assigned locations.

---

## 9. Phase 7: Payment Processing & Automated Billing (Final Phase)

**Goal:** Implement and validate all processor-backed money movement only after the product's non-payment workflows and the multi-tenant SaaS foundation are stable.

### Scope:
- **Platform subscription billing (vendor → tenant):** plan and seat pricing, tenant invoices, automated charges, and automatic suspension and reactivation tied to payment status. Until then, plans, seats, and suspension are manual platform-admin actions.
- **Member billing (tenant → member)**, per tenant, covered by the items below. Decide whether each tenant connects its own processor account (for example a connected-accounts model) or the platform collects on the tenant's behalf.
- Select and integrate a PCI-compliant payment processor using hosted tokenization; never store raw card or bank credentials.
- Payment method vaulting, enrollment charges, staff-confirmed/offline-to-processor transition, refunds, and transaction ledger.
- Automated recurring charges, billing anchors, proration for upgrades, freeze billing rules, and payment reconciliation.
- Smart retry/dunning communications, payment-failure grace periods, recovery, and account-updater integration where available.
- Payment-taking retail/POS, network-use settlement and payouts, add-on charges, and family/corporate consolidated or split billing.
- Apple/Google Wallet pass issuance and lifecycle updates if selected provider capabilities and credentials are available.
- PCI/security review, webhook signature validation, idempotency, audit trails, finance reconciliation, and failure/recovery drills.

### Dependencies: Phases 0–6 are stable. The product owner selects the processor, supplies test credentials, chooses the tenant payout model, and confirms payment, contract, tax/refund, and compliance policies.

### Exit Criteria:
- Processor sandbox enrollment, recurring charges, refunds, retries, and webhooks pass idempotency and failure-recovery tests.
- Payment and membership ledgers reconcile exactly against processor test settlements.
- No raw payment credentials are stored; security and PCI scope are reviewed and approved before production enablement.
- Dunning, cancellation, pause, and plan-change behaviors pass end-to-end staging tests with member-facing notices.
- Production go-live remains blocked until credentials, legal terms, finance reconciliation, and processor/compliance sign-offs are complete.

---

## 10. Cross-Phase Workstreams (Run Continuously, Not Phase-Gated)

| Workstream | Description |
|---|---|
| **Security & Compliance** | PCI-DSS, GDPR/CCPA, and waiver/health-data handling reviews occur at the end of every phase, not just once at the end. |
| **Analytics & KPI Instrumentation** | Each pillar's operational KPIs (defined in its respective PRD) must be instrumented from day one of that pillar's phase, not retrofitted later. |
| **Pilot Studio Feedback Loop** | A rotating panel of 2–3 pilot studios provides weekly feedback throughout all phases; roadmap scope is adjusted based on real operational friction, not only internal assumptions. |
| **Documentation & Enablement** | Staff/admin training guides and member-facing help content are updated in lockstep with each phase's feature releases. |

---

## 11. Phase Gate Governance

Each phase concludes with a **Go/No-Go Steering Review** evaluating:
1. Exit criteria met (as defined per phase above).
2. No open Critical/High severity defects or security findings.
3. Pilot studio operator sign-off on usability and operational readiness.
4. Updated risk register reviewed (see §11).

A phase may proceed to limited production rollout with a documented risk acceptance even if minor (Low/Medium) issues remain open, provided a remediation plan with owners and dates is logged.

---

## 12. Risk Register & Mitigation Summary

| Risk | Phase Impacted | Mitigation |
|---|---|---|
| Payment processor PCI compliance delays | Phase 7 | Use hosted-fields tokenization; never build custom card storage. Select provider and complete compliance review before integration. |
| Hardware/IoT procurement lead times | Phase 4 | Begin vendor contracts and hardware ordering during Phase 1–2, in parallel with software development. |
| Low initial network density undermining Phase 5 value | Phase 5 | Sequence Phase 5 last; require minimum 2+ live studios and defined active-member threshold before kickoff. |
| Retention logic increasing member frustration if mistuned | Phase 2 / Phase 7 | Validate pause and non-payment save offers with operators; pilot payment dunning cadence before enabling processor-backed recovery. |
| Scheduling double-booking bugs eroding instructor trust | Phase 3 | Enforce resource/zone locking at the database constraint layer, not just UI validation; include in Phase 3 exit criteria. |
| Cross-tenant data leak (one studio sees another's data) | Phase 6 onward | Tenant context only from the server session or URL slug. Tenant-aware repository signatures make an unscoped query impossible to write by accident. PostgreSQL RLS with a non-owner runtime role adds defense in depth. A cross-tenant isolation test suite is a required CI gate for every PR, plus an independent security review before the Phase 6 exit. |
| Regressions while moving from NeDB to PostgreSQL | Phase 6 (6.0–6.2) | Build the API test suite first (6.0). Decouple behind repository ports with no behavior change (6.1) before swapping the adapter (6.2). A shared contract suite runs on every adapter. |
| Coupling to one database technology | Phase 6 onward | Business logic depends only on repository ports. Driver and SQL code stays inside adapters. Contract tests define each adapter's guarantees (including atomicity), and a second adapter (in-memory) continuously proves swappability. |
| Demo tenant sprawl degrading the shared platform | Phase 6 (6.5) | Expiry plus an automatic purge, an optional per-user soft cap, demo exclusion from metrics, and per-tenant rate limits. |
| Noisy-neighbor tenants affecting others | Phase 6 onward | Per-tenant rate limits and metrics, indexes leading with `tenant_id`, and query budgets on dashboards. |
| Commercial suspension accidentally blocking safety-critical or member access | Phase 6 (6.4) | Hard requirement (Pillar 8 Epic 8.3): suspension restricts only tenant administrative actions, never member access, check-in, or facility safety. It is covered by an explicit regression test in the Phase 6 suite. |
| Vendor now processes studios' member PII | Phase 6 / Phase 7 | DPA, privacy policy, subprocessor list, retention/deletion SLAs, and per-tenant export/delete must be in place before the first paying tenant stores real member data. |

---

## 13. Product Build Plan — Master Order of Implementation

This section is the single consolidated reference for **"what gets built in what order, and why."** It restates the phase sequence as a flat, dependency-ordered build plan suitable for sprint-planning and staffing conversations, independent of the narrative detail above.

| # | Build Unit | Pillar(s) | Depends On | Why This Position in the Order |
|---|---|---|---|---|
| 1 | Core data model, auth/RBAC, CI/CD, **portable container baseline** | Foundation | None | Everything else is built on top of this. (The CI/test portion is being delivered late, as Phase 6 milestone 6.0.) |
| 2 | Plan catalog, waivers/PAR-Q, contract e-sign, pending enrollment, in-app QR pass | Pillar 3 | #1 | Establishes member identity and in-app access without collecting or processing payment. |
| 3 | Access pause/resume, renewal-date plan changes, cancellation, retention outcomes | Pillar 4 (non-payment scope) | #2 | Provides transparent self-service lifecycle control while preserving access/payment safeguards before processor integration. |
| 4 | Offering catalog, scheduling, booking/waitlist, recovery bookings, pro-shop POS | Pillar 2 | #2, #3 | Ancillary revenue and daily engagement depend on both a stable member base and correct tier entitlement gating from #3. |
| 5 | Asset registry, preventive maintenance, incident tickets, hygiene logs, turnstile hardware integration | Pillar 1 | #1 (data model), #2 (in-app access pass) | Deliberately after #2–#4 in software sequencing, but hardware/IoT **procurement** should start in parallel with #2 since physical lead times are the true critical path, not engineering effort. |
| 6 | Partner network registry, universal passport roaming, usage ledger, aggregator sync | Pillar 5 | #1–#5 (needs multiple live, stable studios to be meaningful) | A network feature is worthless with only one studio; sequenced after the single-studio experience is proven; settlement waits for #9. |
| 7 | Streaks/gamification, loyalty points, merchant marketplace, referral engine, wellness credits | Pillar 6 | #2–#4 (needs check-in and offering-usage data to gamify) | Retention/engagement layer that enriches an already-functioning core; highest ROI once there's real usage data to reward. |
| 8 | Test harness/CI, repository ports, PostgreSQL adapter, multi-tenancy with RLS, platform console, onboarding, plans/seats, demo tenant factory, SaaS operations | Pillar 8 (v2.0.0) | #1–#7 (re-platforms the non-payment feature set) | Turns the single-studio app into a multi-tenant SaaS before more features are built on single-tenant assumptions, and before money movement. |
| 8a | Feature-depth backlog for Pillars 1, 2, 5, 6 (§8.1) | Pillars 1, 2, 5, 6 | #8 | Built tenant-aware from the start; prioritized by pilot-tenant feedback. |
| 9 | Platform subscription billing, processor integration, recurring member billing, payment dunning, POS/settlement, family/corporate billing, wallet passes | Deferred payment scope | #1–#8 and provider/compliance decisions | This is deliberately last; all money movement and its dependent workflows receive their own security, finance, and operational gate. |

> **Parallelizable work, by exception:** Hardware/IoT vendor procurement (build unit #5) can start as early as build unit #2. Hosting-provider selection and legal/compliance preparation for SaaS (DPA, privacy policy) should run in parallel with build unit #8. Processor selection and compliance planning may begin earlier, but implementation and money movement remain gated to build unit #9.

---

## 14. Related Documents

- [`README.md`](file:///c:/Source/antigravitytest/product%20requirement/README.md) — Master PRD overview, personas, and system architecture.
- [`01_gym_studio_maintenance.md`](file:///c:/Source/antigravitytest/product%20requirement/01_gym_studio_maintenance.md) — Pillar 1 detailed specification.
- [`02_gym_studio_offerings.md`](file:///c:/Source/antigravitytest/product%20requirement/02_gym_studio_offerings.md) — Pillar 2 detailed specification.
- [`03_members_enrollment.md`](file:///c:/Source/antigravitytest/product%20requirement/03_members_enrollment.md) — Pillar 3 detailed specification.
- [`04_membership_maintenance.md`](file:///c:/Source/antigravitytest/product%20requirement/04_membership_maintenance.md) — Pillar 4 detailed specification.
- [`05_across_gym_collaboration.md`](file:///c:/Source/antigravitytest/product%20requirement/05_across_gym_collaboration.md) — Pillar 5 detailed specification.
- [`06_members_benefits_and_perks.md`](file:///c:/Source/antigravitytest/product%20requirement/06_members_benefits_and_perks.md) — Pillar 6 detailed specification.
- [`08_saas_platform_multitenancy.md`](./08_saas_platform_multitenancy.md) — Pillar 8 detailed specification (multi-tenant SaaS, tenant isolation, onboarding, seats, demo tenants, SaaS operations).

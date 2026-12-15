# Pillar 8: SaaS Platform, Multi-Tenancy, Tenant Onboarding & Sales Demo PRD

**Document Version:** 2.0.0 (supersedes 1.0.0 "Productization, Licensing & Customer-Deployed Operability")
**Domain:** Multi-tenant data isolation, platform control plane, tenant onboarding and lifecycle, subscription plans and seats, sales demo tenants, tenant-scoped white-labeling, SaaS operations
**Owner:** Platform Owner (the vendor operating the SaaS)
**Decision date:** 2026-12-14

> **Change from v1.0.0:** The product is no longer sold as software that each customer installs on their own infrastructure. It is operated by the vendor as a **multi-tenant SaaS platform**: one platform, one shared PostgreSQL system of record, and many studio businesses (tenants) as customers. Offline signed license files, the customer-run installer, air-gapped image bundles, and customer-run update/rollback tooling are retired (see §8).

---

## 1. Module Overview & Business Value

The vendor runs a single hosted platform. Each studio business that buys the product becomes a **tenant** on that platform. All tenants' data lives in the same database, and every tenant can see and change **only its own data**. Each tenant receives a number of **seats**, which are staff-side user accounts its own people use to run the studio on the platform without vendor involvement.

The sales team needs to show the product to prospects. They can create as many **demo tenants** as they need, each pre-filled with realistic sample data, without engineering help. Demo tenants expire and are cleaned up automatically.

### Key Objectives
- Onboard a new paying studio, from platform-admin action to the studio's first admin signing in, in **≤ 30 minutes** with no engineering involvement.
- Let a sales user create a ready-to-demo tenant in **≤ 2 minutes**, with no cap on the number of demo tenants other than platform capacity.
- **Zero cross-tenant data exposure.** Isolation is enforced by construction in the application's repository layer and again by the database (defense in depth), and it is proven by an automated isolation test suite that gates every release.
- Persistence is loosely coupled: business logic depends only on repository interfaces, so the database technology can be replaced by writing a new adapter that passes the shared repository contract tests.
- Keep the existing domain rule that commercial restrictions (an expired or suspended plan) restrict administrative actions but **never block member access, check-in, or safety-critical facility workflows** during the grace period.

---

## 2. Concepts & Glossary

| Term | Meaning |
|---|---|
| **Platform operator** | The vendor running the SaaS. Uses the **platform console**. |
| **Platform user** | A vendor employee account with a platform role (`platform-admin` or `platform-sales`). Platform users are not members of any tenant. |
| **Tenant** | One customer: a studio business (independent studio, chain, or franchise group). The tenant is the **data-isolation boundary**. |
| **Location** | A physical studio site that belongs to a tenant. A tenant has one or more locations, up to its plan limit. Locations share the tenant's members, staff, branding, and catalog. |
| **Tenant user** | A user account that belongs to exactly one tenant: `admin`, `staff`, `franchise-owner`, or `member`. |
| **Seat** | An active, staff-side tenant user (`admin`, `staff`, `franchise-owner`). Members do **not** consume seats. |
| **Plan** | The subscription tier assigned to a tenant (`STARTER`, `GROWTH`, `ENTERPRISE`). It defines seat, location, and active-member limits and the feature flags. |
| **Demo tenant** | A tenant flagged `isDemo`, created from a **demo template** by a sales user. It has an expiry date and holds only sample data. |
| **Tenant slug** | A unique, URL-safe tenant identifier (for example `anytown-fitness`) used in public URLs. |

---

## 3. Core Functional Epics & Feature Specifications

```mermaid
flowchart LR
    PC["Platform Console (platform-admin / platform-sales)"] --> ON["Tenant Onboarding & Lifecycle"]
    PC --> DEMO["Demo Tenant Factory"]
    ON --> PLAN["Plans, Seats & Entitlements"]
    ON --> T[("Tenant A")]
    ON --> T2[("Tenant B")]
    DEMO --> D1[("Demo tenant 1..n")]
    ISO["Tenant Isolation Layer (repositories + PostgreSQL RLS)"] --- T
    ISO --- T2
    ISO --- D1
    T --> WL["Tenant Branding & Addressing"]
    OPS["SaaS Operations: backup, export, delete, observability"] --- ISO
```

### Epic 8.1: Multi-Tenant Data Isolation (hard requirement)
1. **Tenant id on every tenant-owned record.** Every row owned by a tenant carries a non-null `tenant_id`. Location-scoped records (classes, assets, tickets, check-ins) also carry a `location_id`, which must belong to the same tenant.
2. **The tenant comes from the server, never from the client.** For authenticated requests, the tenant context comes only from the server-side session. For public requests (branding, plan catalog, waiver, enrollment), it comes from the tenant slug in the URL, resolved server-side. A `tenantId` in a request body or query string is never trusted.
3. **Isolation is enforced by construction in repositories.** Every tenant-owned repository method requires a `TenantContext` argument, so it cannot be called without one. No repository method reads across tenants. The only exception is explicitly named platform repositories, which are reachable only from platform-role use cases and return tenant metadata, not member data.
4. **The database enforces it again (defense in depth).** In the PostgreSQL adapter, every tenant-owned table has row-level security keyed on a per-transaction `app.tenant_id` setting. The runtime database role does not own the tables and cannot bypass RLS. Composite foreign keys include `tenant_id`, so one tenant's record cannot point at another tenant's record.
5. **Out-of-scope reads return 404.** Requesting another tenant's record returns `404 Not Found`, never `403`, so the response does not reveal that the record exists.
6. **Uniqueness is per tenant.** Unique business keys are scoped to the tenant: `(tenant_id, email)`, `(tenant_id, asset tag)`, and so on. The same person may hold separate accounts in two tenants.
7. **Background jobs and files.** Scheduled lifecycle reconciliation iterates tenant by tenant and sets the tenant context for each iteration. Stored files (logos, waiver evidence, exports) use tenant-prefixed private object keys.
8. **Isolation test suite.** For every tenant-scoped endpoint, an automated test creates two tenants and asserts that tenant B's users cannot list, read, update, or delete tenant A's records, through either the API or the repository layer. The suite is a required CI gate.

### Epic 8.2: Platform Control Plane & Roles
1. **Platform roles:**
   - `platform-admin`: onboards and offboards real tenants, assigns plans and seat limits, suspends and reactivates tenants, manages platform users, and manages demo tenants and templates.
   - `platform-sales`: creates, lists, extends, resets, and deletes demo tenants, and retrieves demo sign-in credentials. Cannot see or change real tenants.
2. **No member data in the console.** The platform console shows tenant metadata only: name, slug, plan, status, seat usage, location count, active-member count, created date, and expiry for demos. Platform users cannot read member PII or tenant business records. Audited, time-limited support access granted by the tenant admin is a later enhancement (§9).
3. **Separate sign-in.** Platform users sign in at the platform console (`/platform`) with their own accounts and sessions, kept apart from tenant users. Privileged platform accounts should use MFA once an MFA mechanism is adopted.
4. **Platform audit.** Every platform action is written to an append-only platform audit log with actor, action, target tenant, and outcome. Covered actions: create, suspend, plan change, seat change, demo create/reset/delete, and offboard.
5. **Bootstrap.** On an empty database, `PLATFORM_ADMIN_EMAIL` and `PLATFORM_ADMIN_PASSWORD` create the first platform admin. This replaces the current `ADMIN_EMAIL`/`ADMIN_PASSWORD` tenant-admin bootstrap.

### Epic 8.3: Tenant Onboarding & Lifecycle
1. **Onboarding flow (platform-admin):**
   1. Enter the tenant name, slug, plan, any seat or location overrides, the first location (name, address, timezone, currency), and the owner's email.
   2. The platform creates the tenant, its first location, default settings and branding, and an empty catalog in one transaction.
   3. The platform issues a **single-use, expiring invite link** for the tenant's first `admin`. Until email delivery is integrated, the link is shown to the platform admin to send manually.
   4. The tenant admin opens the link, sets a password, and completes first-run setup: branding, membership plans and prices, waiver text, and staff invitations within the seat limit.
2. **Lifecycle states:**

   | State | Meaning |
   |---|---|
   | `active` | Normal operation. |
   | `suspended` | Set manually by platform-admin, for example for non-payment before Phase 7 billing exists. Tenant admin and staff writes are denied, except sign-out, member check-in, access verification, and facility safety workflows. Members keep access and self-service. A persistent banner tells tenant admins to contact the vendor. Reactivation lifts the restriction immediately. |
   | `offboarding` | All tenant users are signed out and blocked. The platform admin can generate a final tenant export. Data is retained for a configurable window (default 30 days). |
   | `deleted` | All tenant-owned rows and files are hard-deleted. Only the platform audit entries and minimal tenant metadata remain. |

   This degradation behavior is carried forward from the retired license-expiry design.
3. **Locations.** Tenant admins can add locations up to the plan's location limit. In the first release, every tenant user can see data for every location in their tenant. Restricting staff to assigned locations is a later enhancement.

### Epic 8.4: Subscription Plans, Seats & Entitlements
1. **Plans** replace the retired license SKUs and reuse their names and starting limits:

   | Plan | Locations | Included seats (placeholder) | Active members | Features |
   |---|---|---|---|---|
   | `STARTER` | 1 | 3 | 500 | member directory, class booking, brand customization |
   | `GROWTH` | 3 | 10 | 5,000 | + facility ops, network roaming (within tenant) |
   | `ENTERPRISE` | 25 | 50 | 25,000 | + advanced admin, support portal |

   Plan definitions are stored in the database and can be edited by platform-admin. A tenant may carry per-tenant overrides of seats, locations, and members.
2. **Seat enforcement.** Creating, inviting, or reactivating a staff-side user beyond the seat limit is rejected with a clear message. The check uses a serialized reservation, so concurrent requests cannot exceed the cap. Deactivating a user frees a seat. Reducing a tenant's seat limit grandfathers existing active users but blocks new ones, the same reduction rule recorded for licenses.
3. **Member and location caps.** These use the same serialized-reservation pattern as today's member-cap logic, scoped per tenant.
4. **Feature flags.** Feature checks (today's `requireLicenseFeature`) become plan-feature checks against the tenant's plan.
5. **No automated billing yet.** Plan changes, seat changes, and suspension are manual platform-admin actions until Phase 7 adds subscription billing. The app never collects payment details before Phase 7.

### Epic 8.5: Sales Demo Tenant Factory
1. **One-click demo.** A `platform-sales` or `platform-admin` user picks a **demo template** and a prospect label, then creates a demo tenant. The platform:
   - provisions the tenant (`isDemo = true`, plan `ENTERPRISE` by default so every feature can be shown);
   - loads the template's sample data (locations, plans, classes, members, assets, tickets, perks);
   - generates sign-in credentials for a demo admin, a demo staff user, and a demo member;
   - shows those credentials to the sales user, who can regenerate them later.
2. **Templates.** Templates are versioned seed data sets maintained in the repository (derived from today's `database/seeds/`). The first template is "Boutique studio, single location". A "Multi-location chain" template follows.
3. **Volume.** There is no product limit on the number of demo tenants. An optional configurable soft cap per sales user protects platform capacity.
4. **Expiry and cleanup.**
   - Each demo tenant expires after a default **14 days**, and a sales user can extend it.
   - Expired demos are blocked at sign-in and hard-deleted after a further **7-day** grace period by a scheduled purge job.
5. **Reset.** A sales user can reset a demo tenant to its template state, replacing today's global `/api/seed/reset`. Reset and seed-load operations are **only ever allowed on demo tenants**.
6. **Marking.** Demo tenants show a persistent "DEMO — sample data only" banner. Demos are excluded from platform business metrics, cannot be converted into paying tenants (a real tenant is onboarded fresh), and must not be used for real member data.
7. **Same isolation.** Demo tenants live on the same platform and database as real tenants and are isolated in exactly the same way.

### Epic 8.6: Tenant Branding & Addressing
1. **Per-tenant branding.** The existing branding (name, logo, primary color, theme, font, currency) moves from a single global configuration to per-tenant settings. Each tenant's members and staff see that tenant's brand.
2. **Addressing (first release).** Each tenant's app is reached at `/t/{tenant-slug}`, which serves the member portal, enrollment, and tenant sign-in. Public API endpoints take the slug, for example `GET /api/public/t/{slug}/branding`. Authenticated API endpoints take the tenant from the session.
3. **Later enhancements.**
   - Subdomains (`{slug}.<platform-domain>`) and customer custom domains with managed TLS.
   - A per-tenant email/SMS sending identity once a messaging provider is selected.

### Epic 8.7: SaaS Operations
1. **Hosting.** The vendor hosts the platform in containers (API, worker, UI) with PostgreSQL. A managed PostgreSQL service is acceptable because the vendor is now the operator. Images stay portable: no hard dependency on a single cloud provider's proprietary services.
2. **Backup and DR.** The platform has:
   - automated daily backups plus point-in-time recovery of the shared database;
   - defaults of RPO ≤ 24 h and RTO ≤ 4 h;
   - a documented, regularly tested restore procedure.

   A whole-database restore affects all tenants. A single tenant is recovered from its own export, not by rolling back the shared database.
3. **Per-tenant export and deletion.**
   - A versioned, documented export of one tenant's data (members, bookings, lifecycle records, maintenance history), available to the tenant admin and to platform-admin during offboarding.
   - A complete hard delete of one tenant.
4. **Releases.** The vendor deploys releases and runs database migrations as a controlled step with expand/contract migrations. Customers never install or update software.
5. **Observability.** Structured logs carry `tenant_id`, `request_id`, and the route, and never PII or secrets. The platform has per-tenant metrics (request volume, errors, seat and member usage) and per-tenant rate limits to contain noisy neighbors.
6. **Support diagnostics.** The tenant-admin diagnostics endpoint returns only that tenant's aggregate status. Platform-wide diagnostics are available to platform-admin only.

---

## 4. Data Models (logical)

Physical schema conventions follow [`../docs/solution-architecture.md`](../docs/solution-architecture.md) (snake_case, UUID keys, `timestamptz`).

```json
{
  "Tenant": {
    "id": "uuid",
    "slug": "anytown-fitness",
    "name": "Anytown Fitness Holdings LLC",
    "status": "active | suspended | offboarding | deleted",
    "isDemo": false,
    "demo": { "templateId": "boutique-single", "prospectLabel": "Acme Gyms", "createdBy": "platformUserId", "expiresAt": "2026-12-28T00:00:00Z" },
    "planCode": "GROWTH",
    "overrides": { "maxSeats": 12, "maxLocations": null, "maxActiveMembers": null },
    "createdAt": "2026-12-14T09:00:00Z"
  },
  "Location": { "id": "uuid", "tenantId": "uuid", "name": "Downtown", "timezone": "America/Chicago", "address": "…" },
  "Plan": { "code": "GROWTH", "maxLocations": 3, "includedSeats": 10, "maxActiveMembers": 5000, "features": ["member-directory", "class-booking", "facility-ops", "brand-customization", "network-roaming"] },
  "TenantSettings": { "tenantId": "uuid", "branding": { "appName": "…", "logo": "…", "primaryColor": "#…", "theme": "dark", "font": "…", "currency": "USD" } },
  "TenantUser": { "id": "uuid", "tenantId": "uuid", "email": "unique per tenant", "role": "admin | staff | franchise-owner | member", "status": "active | disabled", "consumesSeat": "derived: role != member && status == active" },
  "TenantInvite": { "id": "uuid", "tenantId": "uuid", "email": "…", "role": "admin | staff | franchise-owner", "tokenHash": "…", "expiresAt": "…", "usedAt": null },
  "PlatformUser": { "id": "uuid", "email": "globally unique", "role": "platform-admin | platform-sales", "status": "active | disabled" },
  "PlatformAuditEvent": { "id": "uuid", "occurredAt": "…", "actorPlatformUserId": "uuid", "action": "tenant.created | tenant.suspended | demo.reset | …", "tenantId": "uuid", "outcome": "success | denied | failed" }
}
```

Every existing tenant-owned collection becomes tenant-scoped. These are members, classes, bookings, waitlist, enrollments, tenant users, sessions, settings/branding, access passes, facility assets, maintenance tickets, orientation requests, partner/perk/loyalty data, and every future feature table. The current single `studio` record becomes `Tenant` + `Location` + `TenantSettings`. The mapping is in the solution architecture.

---

## 5. User Stories & Acceptance Criteria (Gherkin)

### Scenario 1: Platform admin onboards a new studio
```gherkin
Feature: Tenant onboarding
  Scenario: A new paying studio is onboarded without engineering help
    Given I am signed in to the platform console as a platform-admin
    When I create tenant "Anytown Fitness" with slug "anytown-fitness", plan "STARTER", first location "Downtown", and owner "owner@anytown.example"
    Then the tenant, its first location, and default settings are created together
    And I receive a single-use invite link for the owner that expires in 72 hours
    When the owner opens the link and sets a password
    Then the owner is signed in as admin of "Anytown Fitness" only
    And the owner sees an empty, correctly branded studio with 1 of 3 seats used
```

### Scenario 2: A studio can only see its own data
```gherkin
Feature: Tenant isolation
  Scenario: Cross-tenant access is impossible
    Given tenant "A" has member "m-1" and tenant "B" has staff user "s-1"
    When "s-1" requests member "m-1" by id
    Then the API responds 404 Not Found
    And "s-1" listing members returns only tenant "B" members
    And a direct database query in tenant "B"'s session context returns no tenant "A" rows
```

### Scenario 3: Seat limit
```gherkin
Feature: Seats
  Scenario: Tenant admin cannot exceed the seat limit
    Given tenant "A" has 3 seats and 3 active staff-side users
    When the tenant admin invites another staff user
    Then the request is rejected with "Seat limit reached (3 of 3). Contact your provider to add seats."
    When the tenant admin disables one staff user
    Then the invite succeeds
```

### Scenario 4: Sales spins up a demo studio
```gherkin
Feature: Demo tenant factory
  Scenario: Sales creates a demo for a prospect
    Given I am signed in to the platform console as platform-sales
    When I create a demo from template "Boutique studio, single location" labelled "Acme Gyms"
    Then within 2 minutes a demo tenant exists with sample members, classes, assets, and perks
    And I am shown sign-in credentials for a demo admin, staff user, and member
    And every page of the demo tenant shows a "DEMO — sample data only" banner
    And the demo expires in 14 days unless I extend it
  Scenario: Sales resets a demo after a meeting
    When I reset demo "Acme Gyms"
    Then its data returns to the template state and no other tenant is affected
  Scenario: Sales cannot touch real tenants
    When I try to view or reset a non-demo tenant
    Then the action is denied and recorded in the platform audit log
```

### Scenario 5: Suspended tenant keeps member access
```gherkin
Feature: Graceful suspension
  Scenario: Tenant suspended for non-payment
    Given tenant "A" is suspended by a platform-admin
    When a tenant "A" member presents their access pass and staff verify it
    Then access is granted based on membership status
    But tenant "A" admin writes (for example editing plans or inviting staff) are denied with a renewal message
    And the restriction lifts immediately when the tenant is reactivated
```

---

## 6. Operational & Commercial KPIs

1. **Time to onboard a studio:** platform-admin create to the first tenant-admin sign-in (Target: ≤ 30 minutes).
2. **Demo creation time:** p95 from request to usable demo (Target: ≤ 2 minutes).
3. **Demo → paying tenant conversion (%):** demos created per prospect against tenants onboarded.
4. **Seat utilization (%):** active seats ÷ seat limit per tenant, a signal for upsell.
5. **Cross-tenant isolation incidents:** Target **0**. Every incident is a Sev-1.
6. **Platform availability and API latency:** per the global NFRs, measured per tenant to detect noisy neighbors.

---

## 7. Implications for Other Pillars

- **All pillars (1–6):** Every feature is tenant-scoped by default and must use tenant-aware repositories. New collections must be added to tenant export, tenant deletion, and the isolation test suite.
- **Pillar 5 (cross-gym collaboration):** Roaming between the locations of **one tenant** works natively. Roaming **between tenants** is an opt-in network feature that requires a mutual agreement recorded by both tenants. It exchanges only the minimum entitlement data needed for an access decision, never either tenant's member directory. It is deferred until after Phase 6 (see `05_across_gym_collaboration.md`).
- **Pillar 3 (enrollment):** Public enrollment happens under the tenant URL (`/t/{slug}/join`) and creates a member in that tenant only.
- **Phase 7 (payments):** Adds two separate billing flows: (a) the platform billing tenants for plans and seats, and (b) tenants billing their own members.

---

## 8. Retired Self-Hosted Capabilities

| v1.0.0 capability | Disposition |
|---|---|
| Offline Ed25519-signed license files, `license:keygen`/`license:sign`, `/api/license` | Replaced by database-stored plans and tenant entitlements (Epic 8.4). Remove after Phase 6 milestone 6.4. |
| Expired-license admin-write restriction | Behavior kept and repointed to tenant `suspended` status (Epic 8.3). |
| Customer first-run installer (`deployment/install.mjs`) | Replaced by tenant onboarding in the platform console. |
| Signed air-gapped image bundles (`deployment/images.mjs`) and customer update/rollback (`deployment/update.mjs`) | Retired. Vendor CI/CD deploys releases. |
| NeDB backup/restore helpers (`deployment/backup.mjs`, `api/scripts/data-maintenance.mjs`) | Replaced by PostgreSQL backups/PITR plus per-tenant export. |
| Helm/Terraform for customers, minimum customer infra sheet, LTS policy for customer installs | Not needed. Vendor hosting infrastructure-as-code is an internal concern. |
| Global `/api/seed/reset` | Replaced by demo-tenant reset (Epic 8.5). |
| Admin export and diagnostics | Kept, scoped to one tenant. |
| Branding | Kept, scoped to one tenant. |

The runbook [`../docs/phase6-customer-deployment.md`](../docs/phase6-customer-deployment.md) is kept only as a historical reference until these components are removed.

---

## 9. Open Decisions (with recommended defaults)

Implementation may proceed on the defaults below. Each should be confirmed by the platform owner and recorded in `PROGRESS.md`.

| # | Decision | Recommended default |
|---|---|---|
| 1 | Tenant addressing | Path-based `/t/{slug}` first; subdomains and custom domains later. |
| 2 | Where demo tenants live | Same production platform and database, flagged `isDemo`. Alternative: a separate demo environment. |
| 3 | Demo expiry and purge windows | 14 days to expiry (extendable), purge 7 days later. |
| 4 | Seat counts per plan | Placeholders in Epic 8.4; final values are a commercial decision. |
| 5 | Platform staff access to tenant data | None in the first release; tenant-granted, time-limited, audited support access later. |
| 6 | Identity model | One account per tenant (the same email may exist in several tenants); separate platform accounts. Database-backed auth (scrypt, HttpOnly sessions, CSRF) continues; SSO/OIDC later. |
| 7 | Hosting provider and region | To be chosen. A single region at first; data-residency options later. |
| 8 | Legal and compliance as data processor | DPA, terms of service, privacy policy, subprocessor list, and retention and deletion SLAs must be in place before the first paying tenant holds real member data. |
| 9 | Suspension grace before full lock | Members keep access while `suspended`; access ends only at `offboarding`. |
| 10 | Staff scoping to locations | All tenant staff see all of the tenant's locations in the first release. |

---

## 10. Related Documents

- [`README.md`](./README.md): master PRD, personas, global NFRs.
- [`07_iterative_implementation_roadmap.md`](./07_iterative_implementation_roadmap.md): Phase 6 milestones for this pillar.
- [`05_across_gym_collaboration.md`](./05_across_gym_collaboration.md): cross-tenant roaming note.
- [`../docs/solution-architecture.md`](../docs/solution-architecture.md): multi-tenancy, repository ports, and PostgreSQL design.

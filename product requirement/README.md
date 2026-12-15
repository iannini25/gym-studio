# Gym Studio Enterprise Platform: Master Product Requirements Document (PRD)

**Document Version:** 2.0.0 (2026-12-14: commercial model changed to multi-tenant SaaS)  
**Author:** Senior Product Owner / Director of Fitness Product  
**Status:** Approved for Implementation  
**Target Release:** Multi-Phase Iterative Delivery (Phases 0 – 7)  
**Target Audience:** Engineering Leads, Product Managers, UI/UX Designers, Studio Operations Stakeholders, Franchise Partners, Sales Engineers & Platform Operations

---

## 1. Executive Summary & Product Vision

### 1.1 Product Vision
To build a modern, omnichannel, modular Gym & Fitness Studio Management Platform that unifies end-to-end studio operations: from front-of-house member acquisition and digital smart passes to back-of-house IoT facility maintenance, multi-location gym collaboration clearinghouses, and gamified member loyalty ecosystems.

### 1.1.1 Commercialization Model
The vendor operates the platform as a **hosted, multi-tenant SaaS**. Each studio business that buys the product becomes a **tenant** (a customer) on one shared platform, and all tenants' data lives in one shared PostgreSQL database. A tenant can have one or more locations and receives a number of **seats**, which are staff accounts its own people use to run the studio themselves. A tenant can see and change **only its own data**. The vendor's sales team can create as many expiring **demo tenants** as it needs to show the product to prospects.

This has load-bearing implications across every pillar: every record is tenant-scoped, every feature must be built on tenant-aware repositories, and tenant isolation is enforced both in the application and in the database. These requirements are captured in full in **Pillar 8** (§4). The earlier model, in which each buyer installed the product on its own infrastructure under an offline license file, was retired on 2026-12-14.

### 1.2 Core Problem Statement
Traditional gym management platforms (e.g., legacy systems like Mindbody, ABC Fitness, ClubReady) suffer from significant operational fragmentation:
1. **Siloed Maintenance:** Equipment breakdowns are reported informally via sticky notes or verbal reports, leading to prolonged equipment downtime (MTTR > 14 days), frustrated members, and safety liabilities.
2. **Frictional Enrollment:** Onboarding is often paper-heavy or relies on outdated web forms with disconnected payment processing, causing high drop-off (> 35% on digital funnels).
3. **Rigid Membership Lifecycle:** Members struggle to self-manage freezes, tier changes, or cancellations, resulting in high front-desk overhead and billing disputes.
4. **Isolated Multi-Studio Operations:** Franchises and independent studios lack an automated, trustless clearinghouse mechanism to allow members to cross-roam between locations while accurately settling usage fees.
5. **Shallow Member Retention:** Member perks are either non-existent or disconnected from local merchant ecosystems, resulting in standard industry annual churn rates exceeding 40%.

### 1.3 Solution Architecture Matrix
This platform solves these challenges through six integrated operational pillars, wrapped by a platform pillar that hosts every studio business as an isolated tenant on one SaaS platform:

```mermaid
flowchart TD
    subgraph Core Platform ["Gym Studio Enterprise Platform Core"]
        MNT["1. Studio Maintenance & IoT Operations"]
        OFF["2. Studio Offerings & Resource Engine"]
        ENR["3. Member Enrollment & Smart Onboarding"]
        MEM["4. Membership Maintenance & Subscriptions"]
        COL["5. Across-Gym Collaboration & Clearinghouse"]
        PRK["6. Member Benefits, Loyalty & Merchant Perks"]
    end
    subgraph Commercial Wrapper ["Pillar 8: SaaS Platform & Multi-Tenancy"]
        PKG["Tenant Isolation / Onboarding / Plans & Seats / Demo Tenants / Tenant Branding / SaaS Ops"]
    end

    MNT <--> MEM
    OFF <--> MEM
    ENR --> MEM
    MEM <--> COL
    MEM <--> PRK
    OFF <--> PRK
    PKG -.hosts per tenant.-> MNT
    PKG -.hosts per tenant.-> OFF
    PKG -.hosts per tenant.-> ENR
    PKG -.hosts per tenant.-> MEM
    PKG -.hosts per tenant.-> COL
    PKG -.hosts per tenant.-> PRK
```

---

## 2. Key Business Objectives & Target Metrics (OKRs)

| Metric Category | Baseline (Industry Average) | Target (Platform Target) | Measurement Method |
|---|---|---|---|
| **Member Digital Conversion** | 18% from lead to paid member | **≥ 38%** | Self-serve onboarding funnel analytics |
| **Equipment MTTR (Downtime)** | 12 - 16 days average | **≤ 48 hours** | Maintenance ticketing lifecycle |
| **Annual Member Churn** | 35% - 45% annually | **≤ 18% annually** | Monthly subscription cohort tracking |
| **Front-Desk Admin Hours** | 25 hrs/week per location | **≤ 6 hrs/week** | Automated check-in, billing & waiver logs |
| **Multi-Location Roaming Adoption** | < 5% cross-studio visits | **≥ 22% network usage** | Cross-gym clearinghouse ledger |
| **Perk & Benefit Engagement** | < 10% perk redemption | **≥ 45% monthly active engagement** | Merchant QR scans and loyalty points spent |
| **Time to Onboard a Studio (tenant)** | N/A (new capability) | **≤ 30 minutes** from platform-admin create to first tenant-admin sign-in | Platform audit log (Pillar 8) |
| **Demo Tenant Creation Time** | N/A (new capability) | **≤ 2 minutes** p95 | Platform audit log (Pillar 8) |
| **Cross-Tenant Isolation Incidents** | N/A | **0** (any incident is Sev-1) | Isolation test suite + security incident log (Pillar 8) |

---

## 3. User Personas & Ecosystem Stakeholders

```mermaid
mindmap
  root((Gym Studio Ecosystem))
    Studio Operations
      General Manager / Franchisee
      Operations & Maintenance Technician
      Front Desk Associate
      Class Instructor / Personal Trainer
    End Consumers
      Active Core Member
      Occasional Drop-In / ClassPass Member
      Roaming Multi-Gym Member
    External Partners
      Partner Gym Franchise Operator
      Local Merchant / Wellness Brand
      Third-Party Aggregator Wellhub/ClassPass
    Commercial & Platform
      Prospective Buyer / Franchisor Decision-Maker
      Studio Owner / Tenant Admin
      Vendor Sales Engineer / Customer Success Manager
      Platform Operator
```

### Persona 1: Marcus – The General Manager & Franchisee
- **Role:** Oversees studio P&L, staff scheduling, retention metrics, and equipment uptime.
- **Pain Points:** Needs real-time visibility into MRR, class capacity utilization, overdue dunning balances, and repair costs across equipment assets.
- **Goals:** Single-pane-of-glass dashboard for all operational KPIs, automated staff payroll splits, and audit-ready financial settlement.

### Persona 2: Elena – The Head Maintenance & Facilities Tech
- **Role:** Responsible for preventive maintenance, equipment repairs, HVAC filters, and safety compliance.
- **Pain Points:** Learns of broken cable machines days after the failure; lacks a centralized log of warranty dates and spare parts inventory.
- **Goals:** Instant incident alerts with QR-code equipment scanning, automated work orders, and vendor dispatching.

### Persona 3: Sarah – The Dedicated Studio Member
- **Role:** High-frequency gym-goer attending group spin classes and using free weights 4x weekly.
- **Pain Points:** Forgets plastic key fob, suffers long waitlists for spin classes, unable to freeze membership quickly when traveling.
- **Goals:** Frictionless Apple/Google Wallet pass, 1-click class booking, transparent freeze/upgrade options, and local perks (e.g., 20% off juice bar next door).

### Persona 4: Liam – The Roaming / Traveling Member
- **Role:** Business consultant traveling across cities wanting to workout at partner or franchise gym locations.
- **Pain Points:** Paying double drop-in fees or filling out redundant paper liability waivers at each gym branch.
- **Goals:** Universal Gym Passport with automated access verification and zero front-desk friction.

### Persona 5: Priya – The Studio Owner / Tenant Admin
- **Role:** The first admin of a studio business (tenant) after it signs up. She accepts the onboarding invite, sets up branding, membership plans, prices and waiver, adds locations, and gives her team access by assigning the tenant's seats.
- **Pain Points:** Doesn't want to depend on the vendor for day-to-day changes; worries that other studios on the same platform could see her members or business data; needs to know how many seats she has left.
- **Goals:** Run the studio on the platform independently; certainty that her data is visible only to her own people; a full export of her data whenever she wants it.

### Persona 6: David – The Vendor Sales Engineer / Customer Success Manager
- **Role:** Runs product demos, creates a demo studio for each prospect, and supports plan and seat upgrade conversations with existing tenants.
- **Pain Points:** Needs a realistic, disposable demo studio in minutes, without asking engineering, and must be able to reset it between meetings.
- **Goals:** Create as many demo studios as needed from ready-made templates, with sign-in credentials for admin, staff, and member views; automatic expiry so old demos don't pile up; visibility into a tenant's seat usage to drive upgrades, without access to its member data.

### Persona 7: Omar – The Platform Operator
- **Role:** Vendor employee who runs the SaaS platform: onboards new paying studios, assigns plans and seats, suspends or offboards tenants, and oversees platform health, backups, and releases.
- **Pain Points:** Every new customer must be set up quickly and identically; any cross-tenant data exposure would be a business-ending incident.
- **Goals:** A platform console to onboard a studio in under 30 minutes; plan and seat management; an audit trail of every platform action; per-tenant export and deletion for offboarding.

---

## 4. Documentation Structure

This Product Requirements Document (PRD) suite is modularized into specialized domain specifications located in this directory:

| Document | File | Core Focus |
|---|---|---|
| **Pillar 1** | [`01_gym_studio_maintenance.md`](file:///c:/Source/antigravitytest/product%20requirement/01_gym_studio_maintenance.md) | Asset inventory, preventive maintenance, IoT telemetry, cleaning logs, incident ticketing & smart turnstile integration. |
| **Pillar 2** | [`02_gym_studio_offerings.md`](file:///c:/Source/antigravitytest/product%20requirement/02_gym_studio_offerings.md) | Group fitness, personal training (PT), recovery room bookings, pro-shop retail POS & dynamic workshops. |
| **Pillar 3** | [`03_members_enrollment.md`](file:///c:/Source/antigravitytest/product%20requirement/03_members_enrollment.md) | Omnichannel onboarding, digital waivers (PAR-Q), identity verification, credit card tokenization & digital wallet pass provisioning. |
| **Pillar 4** | [`04_membership_maintenance.md`](file:///c:/Source/antigravitytest/product%20requirement/04_membership_maintenance.md) | Subscription tiers, freeze/pause rules, upgrades/downgrades, cancellations, dunning engine & family/corporate accounts. |
| **Pillar 5** | [`05_across_gym_collaboration.md`](file:///c:/Source/antigravitytest/product%20requirement/05_across_gym_collaboration.md) | Multi-location roaming, inter-studio clearinghouse & financial settlement, partner gym networks & aggregator APIs. |
| **Pillar 6** | [`06_members_benefits_and_perks.md`](file:///c:/Source/antigravitytest/product%20requirement/06_members_benefits_and_perks.md) | Gamification streaks, tiered loyalty perks, local merchant partner marketplace, referral engine & wellness insurance credits. |
| **Roadmap** | [`07_iterative_implementation_roadmap.md`](file:///c:/Source/antigravitytest/product%20requirement/07_iterative_implementation_roadmap.md) | Phase-by-phase delivery plan (Phase 0 through Phase 7), milestone gates, sprint schedules, resource allocation, risk mitigation & the consolidated **Product Build Plan**. |
| **Pillar 8** | [`08_saas_platform_multitenancy.md`](./08_saas_platform_multitenancy.md) | Multi-tenant SaaS platform: tenant data isolation, platform console and roles, tenant onboarding and lifecycle, plans and seats, sales demo tenant factory, tenant branding and addressing, and SaaS operations (backup, per-tenant export and deletion, observability). |
| **Solution Architecture** | [`../docs/solution-architecture.md`](../docs/solution-architecture.md) | Proposed implementation architecture, clean-architecture boundaries, technology stack, engineering standards, data/security model, logging, auditing, transaction integrity, and deployment guidance. |

---

## 5. System Architecture & High-Level Domain Model

```mermaid
erDiagram
    PLATFORM ||--o{ TENANT : hosts
    TENANT }|--|| PLAN : subscribes_to
    TENANT ||--o{ TENANT_USER : has_seats_for
    TENANT ||--o{ STUDIO : "operates (locations)"
    TENANT ||--o{ MEMBER : owns
    STUDIO ||--o{ ASSET : owns
    STUDIO ||--o{ OFFERING : provides
    STUDIO ||--o{ ROOM_ZONE : contains
    STUDIO ||--o{ TURNSTILE_CONTROLLER : operates
    OFFERING ||--o{ SCHEDULE_SLOT : schedules
    SCHEDULE_SLOT ||--o{ BOOKING : reserves
    MEMBER ||--o{ BOOKING : places
    MEMBER ||--o{ MEMBERSHIP_CONTRACT : holds
    MEMBERSHIP_CONTRACT }|--|| SUBSCRIPTION_TIER : defines
    MEMBER ||--o{ ATTENDANCE_LOG : generates
    ATTENDANCE_LOG }|--|| TURNSTILE_CONTROLLER : validated_by
    MEMBER ||--o{ PERK_REDEMPTION : redeems
    MEMBER ||--o{ INCIDENT_TICKET : reports
    ASSET ||--o{ MAINTENANCE_TASK : requires
    STUDIO ||--o{ SETTLEMENT_TRANSACTION : participates_in
```

> In the data model, a **tenant** is the customer (studio business) and the isolation boundary; a **studio** in the diagram above is one of the tenant's **locations**. Every entity in the diagram belongs to exactly one tenant.

---

## 6. Global Non-Functional Requirements (NFRs)

### 6.1 Security & Compliance
1. **PCI-DSS Level 1 Compliance:** No raw credit card or bank account data is stored on platform servers. All payment flows must use tokenized vaults via Stripe, Adyen, or Braintree.
2. **HIPAA & GDPR / CCPA:** Medical questionnaire responses (PAR-Q health forms) must be encrypted at rest (AES-256) and segregated from general marketing profile data.
3. **Audit Trails:** All contract signing, waiver acceptances, membership status transitions, and monetary adjustments must generate immutable append-only audit logs.

### 6.2 Performance & Availability
1. **Turnstile / Access Control Latency:** Access control decisions (RFID/NFC/QR scan) must resolve in **< 300 milliseconds** end-to-end to prevent queuing at entry gates.
2. **Offline-First Resilience:** In the event of WAN/internet outage, local IoT controllers must validate recent active member passes from local cache for up to 72 hours.
3. **Core API Latency:** 95th percentile API response time must remain **< 150ms** under peak morning (06:00 - 08:30) and evening (17:00 - 20:00) traffic spikes.
4. **Availability SLA:** 99.95% system uptime for member-facing mobile applications and back-office management portals.

### 6.3 Multi-Tenancy & SaaS Operability (Pillar 8)
1. **Tenant Isolation:** A tenant can never read or change another tenant's data. This is enforced by tenant-aware repositories in the application and by PostgreSQL row-level security, and is verified by a cross-tenant isolation test suite that gates every release.
2. **Loosely Coupled Persistence:** Business logic depends only on repository interfaces. Database-specific code lives only in adapters, and replacing the database technology means writing a new adapter that passes the shared repository contract tests, not changing business logic.
3. **Graceful Commercial Restriction:** Suspending a tenant restricts only its administrative actions. Member access, check-in, and safety-critical facility workflows keep working until the tenant is offboarded.
4. **Portable Hosting:** Services ship as containers and avoid hard dependencies on a single cloud provider's proprietary services. A managed PostgreSQL service is acceptable.
5. **Data Portability & Deletion:** Each tenant can export its full data in a documented, versioned format, and the platform can completely delete one tenant's data on offboarding.
6. **Edge Access Resilience:** The turnstile/edge path still meets the 72-hour offline requirement (§6.2). Edge controllers cache signed entitlements for their own tenant and location only.

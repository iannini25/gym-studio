# Project Progress Tracker

Update this file at the end of every working session. A new session should read it first.

Roadmap source: [product requirement/07_iterative_implementation_roadmap.md](./product%20requirement/07_iterative_implementation_roadmap.md)

Stack: React/TS SPA (`ui/`), Express/TS API (`api/`), NeDB storage. Build with `npm run build:api` and `npm run build:ui`. Lint with `npm run lint --prefix ui`. There is no test runner; use isolated API smoke tests (temp `DATA_DIR`, `PORT=5150`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`).

Last updated: 2026-11-11 (off-host backup automation and signed air-gapped image bundles added; Phase 6 exit criteria remain outstanding)

## Decisions made

- All payment processing is deferred to a distinct final phase after productization: no payment tokenization, processor charges, automated recurring billing, proration, processor-backed dunning, wallet payment-pass synchronization, retail payment settlement, or family/corporate billing is implemented before then.
- Until contract terms are captured, cancellation takes effect after the recorded membership end date and access remains available through that date.
- Membership pause, scheduled plan changes, cancellation requests, and retention offers are lifecycle records only; the app does not collect payment data or process charges/refunds.
- Authentication is database-driven (scrypt passwords, HttpOnly cookie sessions, CSRF token). There is no external identity provider.
- Roles: admin, staff, franchise-owner, member.
- License reductions grandfather existing records and deny operations that add licensed usage after the cap is reached.

## Phase status

| Phase | Scope | Status |
|-------|-------|--------|
| 0 | Foundations, data model, infra-agnostic baseline | Not formally tracked; basic API/UI/DB exist |
| 1 | Members enrollment and digital membership | Done, except payment (deferred) |
| Branding (Epic 8.4 subset) | Admin-configurable name, logo, currency, primary color, theme, and font family | Done (commit `9113ce9`; theme/font added 2026-10-13) |
| 2 | Membership lifecycle (non-payment scope) | Done: scheduled pause/resume, renewal-date plan changes, end-of-term cancellation, exit reasons, retention offers, and lifecycle metrics. Billing-dependent behavior deferred to Phase 7 |
| 3 | Studio offerings, scheduling and retail | Done: waitlist enrollment, capacity promotion, and class scheduling affordances shipped |
| 4 | Facility maintenance and IoT | Done: asset registry and maintenance ticket workflow shipped in the operating dashboard |
| 5 | Cross-gym network and perks | Done: partner-network, loyalty passport, and merchant-perk marketplace surfaced in the studio detail experience |
| 6 | Productization and customer-deployed readiness | In progress: Compose install, offline license enforcement, scheduled off-host backup helper, signed air-gapped image bundles, export, and diagnostics added; infrastructure templates and external validation remain |
| 7 | Payment processing and automated billing (final phase) | Deferred: provider selection, credentials, and PCI/compliance readiness are not yet defined |

## Done

- Phase 1: enrollment wizard, waiver/PAR-Q, contract hash evidence, duplicate review, rotating QR access pass and staff verify, class booking, offline-payment confirmation, staff account management, member directory.
- Phase 2 (non-payment lifecycle): validated 14–90 day pauses with a 90-day annual cap, three-day in-app resume reminder, and scheduled resume; tier-correct upgrades/downgrades applied after the current term; cancellable plan changes; end-of-term cancellation with structured reasons; retention pause/downgrade offers; lifecycle history; background state reconciliation; and admin pause/retention/cancellation metrics.
- Phase 3 (initial rollout): class waitlist registration, automatic waitlist promotion on cancellations, and UI affordances for full-class enrollment.
- Phase 4 (initial rollout): facility asset registry, maintenance ticket triage, and operations dashboard summary for asset health and outage tracking.
- Phase 5 (initial rollout): cross-gym partner network, loyalty passport data, and local merchant-perk marketplace surfaced in the studio detail experience.
- Phase 6 (initial rollout): single-host Docker Compose API/UI images with a prompted first-run installer and initial-admin bootstrap; Ed25519 offline-signed license generation/import and local signature verification; expired/unlicensed admin write restrictions with explicit access/check-in/facility/renewal exceptions; API feature checks for class booking, branding changes, and network-data edits; serialized member-cap reservations for new enrollment, seed-reset cap validation, and a studio-cap check before studio insertion; admin license status banner; hash-verified NeDB backup/restore and semantic-version image rebuild/rollback helpers; admin data export and sanitized runtime diagnostics; automated host-scheduled off-host backup helper with checksum revalidation and retention; signed Ed25519 offline image bundle export/import and no-build air-gapped installation mode; and a deployment runbook documenting limits and setup.
- Branding: public `GET /api/branding`, admin-only validated `PUT /api/branding`, Branding panel on the admin dashboard, UI-wide name/logo/color/currency formatting, currency-aware contract text, neutral sample branding defaults in API/UI/seed data, and saved dark/light theme plus font-family selection.
- Orientation scheduling: members can submit one preferred date/time request at a time, view request history, and cancel pending requests; admin/staff can review, confirm, or decline requests. This is manual confirmation only—no calendar booking or outbound messaging is connected.

## Known gaps and next steps

1. Phase 6 feature enforcement covers only current class-booking, branding, and network-data write surfaces; there is no UI-wide feature gate, no current API surface for `advanced-admin`/`support-portal`, and safety/maintenance workflows remain intentionally available. Member enrollment and seed-reset caps are enforced; studio caps are only checked when inserting the single studio record supported by the current data model. Mail/SMS delivery is not integrated; custom domains require customer-managed DNS and reverse-proxy configuration.
2. Phase 6 still lacks Helm, Terraform, tested multi-tier production sizing, release registry/provenance attestations, an approved LTS policy, sanitized log bundling, and formal support SLAs. Signed air-gapped bundles are implemented but untested on an offline host. The update helper still rebuilds a checked-out source tree rather than applying a signed release bundle.
3. Phase 6 exit criteria remain open: Docker build/Compose clean-room validation, independent customer installation within two business days, independent rollback drill, sales-trial sign-off, and production sizing/DR exercises. Docker is unavailable in the current implementation environment; the Compose images and air-gapped workflow could not be exercised here.
4. Phase 7 payment work: processor selection and tokenization, recurring charges, proration, smart payment dunning/retries, payment reconciliation, wallet-pass synchronization, and payment/settlement-dependent retail, network, family, and corporate workflows.
5. Wallet pass issuance remains unimplemented; the current access pass is a 30-second, single-use in-app QR. Apple/Google wallet implementation needs platform signing credentials and decisions about rotating barcodes, revocation, and offline access. Freeze-end reminders are displayed in-app; outbound email/SMS and the day-1/day-7/day-30 welcome journey need a selected delivery provider, credentials, and consent policy. Orientation requests are collected and manually confirmed in-app, but automated calendar booking and trainer-intro scheduling are not implemented. Government-ID/selfie verification and legal review of the waiver remain open; KYC and waiver approval require external provider/legal decisions.
6. Currency changes formatting only and does not convert prices. Generic fallback branding affects new/default installations and seed resets; it does not overwrite branding or studio records already persisted in a customer database.

## Scope note (2026-11-11)

- This session was explicitly scoped to remaining Phase 6 productization work, excluding payment, billing, and authentication changes. Added the off-host backup runner and signed offline image bundle workflow. Infrastructure templates, commercial policy decisions, and customer-side acceptance drills remain open rather than being represented as complete without the required platform or customer environment.

## Housekeeping

- Login throttling is in-memory and IP-based.
- `/api/seed/reset` re-seeds demo data and clears member accounts, bookings, enrollments, access passes, and orientation requests. Branding is kept.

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

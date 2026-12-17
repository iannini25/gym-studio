# Gym Studio Membership Management Platform

Full-stack gym management platform with a React + TypeScript SPA, a RESTful API, and PostgreSQL.

```
├── ui/              # React + TypeScript SPA (Vite, Lucide icons, glassmorphism theme)
├── api/             # Express + TypeScript backend REST API
└── database/        # Seed documents
    └── seeds/       # Seed documents per profile: dev/ and demo/ (members.json, studio.json)
```

---

## ⚡ Quick Start

Run the UI, the API and the database with one command from the repo root (needs Node 22+, and Docker for the database unless you set `DATABASE_URL`; on the first run it installs the `api/` and `ui/` dependencies):

| Command | What runs |
| --- | --- |
| `npm start` | Local processes (API in watch mode + Vite) with the **dev** seed |
| `npm start -- -demo` | Local processes with the **demo** seed |
| `npm start -- -docker` | Everything in Docker with the **dev** seed |
| `npm start -- -docker -demo` | Everything in Docker with the **demo** seed |
| add `-reset` | Delete that profile's data first, so it is reseeded |

The same flags work without npm's `--`: `.\run -demo` (Windows) or `./run.sh -demo` (macOS, Linux, Git Bash). `npm start -- -help` lists them.

- **Local:** UI at `http://localhost:5173`, API at `http://localhost:5000/api`. Data lives in PostgreSQL, one schema per profile (`dev`, `demo`): in `DATABASE_URL` if you set it (shell or `api/.env`), otherwise in a PostgreSQL container the command starts (`gym-studio-postgres`, port 55432, data in the Docker volume of the same name). Press Ctrl+C to stop; the container stops too and keeps its data.
- **Docker** (`compose.local.yaml`; needs Docker Desktop or Docker Engine with Compose): UI at `http://localhost:8080`, API behind it at `/api`, PostgreSQL in its own container. Data lives in a volume per profile (`gym-studio-dev_pgdata`, `gym-studio-demo_pgdata`). Run one profile at a time; both use port 8080.
- **Sign in** as `admin@studio.test` / `local-admin-password`, unless `ADMIN_EMAIL`/`ADMIN_PASSWORD` are set in your shell or `api/.env`.

**Seed profiles** (`database/seeds/<profile>/`, picked with `SEED_PROFILE`; the API seeds an empty database and `POST /api/seed/reset` reseeds from the same profile):
- `dev`: a small, predictable set. "DEV LOCAL STUDIO", 3 classes, 2 assets, 1 ticket, and 7 members (`*@dev.test`), each in a different state: active, expiring soon, expired, frozen, pending payment, suspended, and cancellation requested.
- `demo`: the full sales-demo studio and members. This is also what the API uses when `SEED_PROFILE` is unset, and what the tests use.

### Running the API and UI by hand
Configure `api/.env` first (see `api/.env.example`). Set `DATABASE_URL` to a PostgreSQL database (and optionally `DATABASE_SCHEMA`, default `public`); the API creates its tables on startup. For a new database, set both `ADMIN_EMAIL` and `ADMIN_PASSWORD` (at least 12 characters) to bootstrap the first administrator. Existing administrator passwords are not overwritten on restart.

```bash
cd api && npm install && npm run dev     # http://localhost:5000
cd ui && npm install && npm run dev      # in a second terminal: http://localhost:5173
```

- Health check: `http://localhost:5000/api/health`
- Members API: `http://localhost:5000/api/members`
- Studio API: `http://localhost:5000/api/studio`
- Classes API: `http://localhost:5000/api/classes`

---

## Product Direction: Multi-Tenant SaaS (Phase 6)

As of 2026-12-14 the product is being turned into a **vendor-operated multi-tenant SaaS**:
- each studio business is an isolated tenant with one or more locations and a number of staff seats;
- all tenants share one PostgreSQL database behind loosely coupled repository interfaces;
- the sales team can create unlimited, expiring demo studios.

See [Pillar 8](product%20requirement/08_saas_platform_multitenancy.md), the [roadmap](product%20requirement/07_iterative_implementation_roadmap.md) (Phase 6 milestones 6.0–6.6), and [PROGRESS.md](PROGRESS.md). **The running code is single-studio, on PostgreSQL since milestone 6.2; multi-tenancy is milestone 6.3.**

The earlier self-hosted tooling (Docker Compose installer, offline signed licenses, air-gapped bundles, NeDB backup and update helpers) is documented in [docs/phase6-customer-deployment.md](docs/phase6-customer-deployment.md). It is **superseded** and will be removed in milestone 6.6.

---

## 🗄️ Database Architecture
- **Engine**: PostgreSQL (17 in the local containers), reached only through repository ports; the PostgreSQL adapter and its versioned migrations are in `api/src/infrastructure/persistence/postgres/`. The API applies pending migrations on startup.
- **Configuration**: `DATABASE_URL` (required) and `DATABASE_SCHEMA` (default `public`).
- **Initial Seeds**: Tracked in `database/seeds/dev/` and `database/seeds/demo/` (`members.json`, `studio.json`), chosen by `SEED_PROFILE` (default `demo`), loaded into an empty database.

> The target is one shared, multi-tenant PostgreSQL database with row-level security for tenant isolation (Phase 6 milestone 6.3). See [docs/solution-architecture.md](docs/solution-architecture.md).

---

## 🔌 API Endpoints Reference

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/api/health` | Health status and database engine info |
| `POST` | `/api/auth/login` | Sign in and start a database-backed session |
| `GET` | `/api/auth/me` | Restore the current session and CSRF token |
| `POST` | `/api/auth/logout` | Revoke the current session |
| `GET` | `/api/auth/users` | List staff accounts (admin) |
| `POST` | `/api/auth/users` | Create a staff or franchise-owner account (admin) |
| `PATCH` | `/api/auth/users/:id` | Disable/enable or reset a staff account (admin) |
| `GET` | `/api/enrollments/plans` | Published membership plans and monthly prices |
| `GET` | `/api/enrollments/waiver` | Current sample waiver text/version (requires legal review) |
| `POST` | `/api/enrollments` | Save signed enrollment and create a member account; membership remains pending |
| `GET` | `/api/members` | List members (admin, staff, franchise owner) |
| `GET` | `/api/members/:id` | Get an authorized member record |
| `PATCH` | `/api/members/:id/duplicate-review` | Complete staff review of a possible name/phone duplicate |
| `POST` | `/api/members/:id/activate` | Activate after a staff member confirms payment was collected outside the app |
| `POST` | `/api/members/:id/renew` | Renew after staff confirms payment was collected outside the app |
| `POST` | `/api/members/:id/freeze` | Schedule a 14–90 day access pause (maximum 90 days per calendar year) |
| `POST` | `/api/members/:id/resume` | End or cancel an active/scheduled access pause |
| `POST` | `/api/members/:id/upgrade` | Schedule an upgrade for the next membership term |
| `POST` | `/api/members/:id/downgrade` | Schedule a downgrade for the next membership term |
| `POST` | `/api/members/:id/cancel-plan-change` | Cancel a scheduled tier change before it takes effect |
| `POST` | `/api/members/:id/cancel` | Record an end-of-term cancellation, exit reason, or retention-offer outcome |
| `POST` | `/api/members/:id/check-in` | Staff/admin recorded check-in for an active, paid member |
| `GET` | `/api/studio` | Studio details, amenities, hours, trainers & announcements |
| `PUT` | `/api/studio` | Update studio details (admin) |
| `GET` | `/api/classes` | List studio classes with available spots |
| `GET` | `/api/classes/bookings/me` | List the signed-in member's class reservations |
| `POST` | `/api/classes/:id/book` | Reserve a spot (active, paid member only) |
| `POST` | `/api/classes/:id/cancel` | Cancel the signed-in member's reservation |
| `GET` | `/api/access/pass` | Issue a short-lived signed QR access token |
| `POST` | `/api/access/verify` | Validate and consume a QR token (staff/admin access reader) |
| `POST` | `/api/seed/reset` | Reset demo data (admin) |

### Phase 1 enrollment status

Use **Join the studio** in the UI to select a plan, submit contact details, complete the health-screening questionnaire, accept the sample waiver and contract summary, and sign by typing the member's name. A guardian co-signature is collected for applicants under 18. Individual health answers and date of birth are not retained; only the health-clearance flag and document-signature evidence are recorded.

Authentication uses the local database: passwords are scrypt-hashed, opaque sessions are stored by token hash, cookies are HttpOnly/SameSite, and authenticated mutations require a session CSRF token. Public enrollment creates a member account; the initial administrator is bootstrapped from `ADMIN_EMAIL` and `ADMIN_PASSWORD`. Configure `UI_ORIGINS` for the browser origins you use.

Enrollment creates a pending member and account. Payment processing is intentionally deferred to final Phase 7: no card/bank data is collected and no processor is integrated. Staff/admin can record an explicit confirmation that payment was collected outside the app before activating or renewing a member. Only active, paid, unexpired accounts can book classes or receive a rotating, signed, one-use in-app QR token; staff/admin access readers can validate it through `/api/access/verify`. This is not an Apple/Google Wallet pass and no physical scanner integration is included.

### Phase 2 membership lifecycle

Members can schedule and end access pauses, schedule a tier change for after the current membership term, and request cancellation effective after the recorded end date while retaining access through that date. A pause reminder appears in the app during the three days before scheduled access resumes. Cancellation requests capture an exit reason and offer a pause or lower tier; accepted/declined retention outcomes feed the admin dashboard. Lifecycle state changes are reconciled automatically by the API. These features do not suspend or collect charges, calculate proration, issue refunds, or synchronize external wallet passes. Processor-backed billing, payment dunning, wallet synchronization, POS/network settlement, and family/corporate billing are deferred to Phase 7; see [the roadmap](product%20requirement/07_iterative_implementation_roadmap.md).

Possible duplicate screening compares normalized name and phone and queues a staff review; it is not identity verification. No government ID, selfie, or liveness data is collected. SMS welcome nudges, orientation automation, provider-based wallet issuance, payment, and legal review of the sample waiver still require external services or operational setup. This remains a development prototype, not a production-ready deployment.

---

## 🏋️‍♂️ Frontend Features
- **Admin Management Portal**: Member directory and filters, enrollment duplicate-review queue, explicit offline-payment activation/renewal confirmations, guarded member edits, and demo reset for administrators.
- **Member Portal**: Profile self-service, membership status, studio details, health-clearance-aware class reservations, and a rotating signed QR access pass after activation.
- **Protected data**: Member and staff records are fetched from the authenticated API; there is no local-storage fallback for member PII or write operations.

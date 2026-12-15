# Gym Studio Document Database

> This folder describes the current single-studio scaffold, which uses NeDB. The target is one shared, multi-tenant PostgreSQL database behind repository ports (Phase 6 milestones 6.1–6.3), with migrations owned by the PostgreSQL adapter. `seeds/` will become demo-tenant templates in milestone 6.5. See [the solution architecture](../docs/solution-architecture.md) §5.1, §7.4, §7.5.

This folder stores the database data, initial seeds, and configurations for the open-source document database engine.

## Document Database Architecture
- **Engine**: Open-Source Document Database (`@seald-io/nedb` persistent disk store) with seamless optional MongoDB / MongoDB Atlas connectivity via `MONGODB_URI`.
- **Format**: JSON Document format (schema-flexible, nested documents, arrays of subdocuments).
- **Collections**:
  - `members`: Gym members with nested emergency contact, membership tier, validity period, and check-in history.
  - `studio`: Studio details, amenities, certified trainer roster, announcements, and guidelines.
  - `classes`: Studio class schedules with real-time capacity and reservation tracking.

## Directories
- `data/`: Active persistent database files generated and queried by the API. `npm start` keeps one folder per seed profile (`data/dev/`, `data/demo/`); running the API by hand without `DATA_DIR` uses `data/` itself.
- `seeds/dev/`, `seeds/demo/`: Initial documents (`members.json`, `studio.json`) used for seeding an empty database and for a reset. `SEED_PROFILE` picks the folder (default `demo`).

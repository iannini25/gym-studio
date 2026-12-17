# Seed data

The database is PostgreSQL (milestone 6.2). Its schema is owned by the PostgreSQL adapter's versioned migrations, in `api/src/infrastructure/persistence/postgres/migrations.ts`; nothing in this folder defines it. See [the solution architecture](../docs/solution-architecture.md) §5.1, §7.4, §7.5.

This folder holds only the seed documents:

- `seeds/dev/`: a small set, one member per lifecycle state.
- `seeds/demo/`: the full set. The tests use it, and it is the default when `SEED_PROFILE` is unset.

Each has `members.json` and `studio.json` (the studio profile, with its classes, facility assets, and maintenance tickets). On startup, the API loads the profile named by `SEED_PROFILE` into an empty database through the repository ports, and a demo reset loads it again. Milestone 6.5 turns these into demo-tenant templates.

`data/` held the NeDB files of the retired storage (before 6.2). The API no longer reads it, and `.gitignore` still keeps any leftover `.db` files out of git; delete the folder when you no longer need them.

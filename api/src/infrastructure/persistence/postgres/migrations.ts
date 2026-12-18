// Versioned schema migrations of the PostgreSQL adapter, applied in order by init() and recorded in
// schema_migrations. They are SQL kept in a TypeScript module, so they ship inside the compiled adapter
// (dist/ and the container image) without a copy step.
//
// Rules: never edit or reorder a migration that has been merged; add a new one with the next version.
// Every migration runs in the same transaction as the others that are pending, so a failure applies none.

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

// 0001: one table per collection (docs/solution-architecture.md §7.5).
// - Every tenant-owned table starts with tenant_id. Migration 2 adds the tenants table and the foreign
//   keys to it.
// - `data` holds the whole domain record as JSONB, exactly as the ports pass it. The columns that keys,
//   constraints, and lookups need are generated from it, so the record is the one source of truth.
// - Unique keys are per tenant: they all lead with tenant_id.
const INITIAL_SCHEMA = `
CREATE TABLE members (
  tenant_id uuid NOT NULL,
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  PRIMARY KEY (tenant_id, id)
);

-- The studio profile has no id of its own; 6.3 replaces it with tenants and locations.
CREATE TABLE studios (
  row_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id uuid NOT NULL,
  data jsonb NOT NULL
);
CREATE INDEX studios_tenant_idx ON studios (tenant_id, row_id);

CREATE TABLE classes (
  tenant_id uuid NOT NULL,
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE class_bookings (
  tenant_id uuid NOT NULL,
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  booking_key text GENERATED ALWAYS AS (data->>'bookingKey') STORED,
  member_id text GENERATED ALWAYS AS (data->>'memberId') STORED,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, booking_key)
);
CREATE INDEX class_bookings_member_idx ON class_bookings (tenant_id, member_id);

CREATE TABLE class_waitlist (
  tenant_id uuid NOT NULL,
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  waitlist_key text GENERATED ALWAYS AS (data->>'waitlistKey') STORED,
  class_id text GENERATED ALWAYS AS (data->>'classId') STORED,
  member_id text GENERATED ALWAYS AS (data->>'memberId') STORED,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, waitlist_key)
);
CREATE INDEX class_waitlist_class_idx ON class_waitlist (tenant_id, class_id);
CREATE INDEX class_waitlist_member_idx ON class_waitlist (tenant_id, member_id);

CREATE TABLE enrollments (
  tenant_id uuid NOT NULL,
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  member_id text GENERATED ALWAYS AS (data->>'memberId') STORED,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, member_id)
);

CREATE TABLE tenant_users (
  tenant_id uuid NOT NULL,
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  email text GENERATED ALWAYS AS (data->>'email') STORED,
  member_id text GENERATED ALWAYS AS (data->>'memberId') STORED,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, email)
);
CREATE INDEX tenant_users_member_idx ON tenant_users (tenant_id, member_id);

CREATE TABLE tenant_sessions (
  tenant_id uuid NOT NULL,
  data jsonb NOT NULL,
  token_hash text GENERATED ALWAYS AS (data->>'tokenHash') STORED,
  user_id text GENERATED ALWAYS AS (data->>'userId') STORED,
  PRIMARY KEY (tenant_id, token_hash)
);
CREATE INDEX tenant_sessions_user_idx ON tenant_sessions (tenant_id, user_id);

-- Per-tenant settings and secrets, one row per key (branding, the access-pass signing key).
CREATE TABLE tenant_settings (
  tenant_id uuid NOT NULL,
  key text NOT NULL,
  value jsonb NOT NULL,
  PRIMARY KEY (tenant_id, key)
);

-- Deployment-wide state of the retired license model; removed with the license code in milestone 6.6.
CREATE TABLE deployment_settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  imported_at timestamptz
);

-- One current pass per member.
CREATE TABLE access_passes (
  tenant_id uuid NOT NULL,
  data jsonb NOT NULL,
  member_id text GENERATED ALWAYS AS (data->>'memberId') STORED,
  PRIMARY KEY (tenant_id, member_id)
);

CREATE TABLE facility_assets (
  tenant_id uuid NOT NULL,
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  tag_code text GENERATED ALWAYS AS (data->>'tagCode') STORED,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, tag_code)
);

CREATE TABLE maintenance_tickets (
  tenant_id uuid NOT NULL,
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  asset_id text GENERATED ALWAYS AS (data->>'assetId') STORED,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX maintenance_tickets_asset_idx ON maintenance_tickets (tenant_id, asset_id);

CREATE TABLE orientation_requests (
  tenant_id uuid NOT NULL,
  data jsonb NOT NULL,
  id text GENERATED ALWAYS AS (data->>'id') STORED,
  member_id text GENERATED ALWAYS AS (data->>'memberId') STORED,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX orientation_requests_member_idx ON orientation_requests (tenant_id, member_id);
`;

// 0002: the tenants table (milestone 6.3). A platform table: not tenant-owned, metadata only.
// - Every tenant-owned table gets a foreign key to it, so no row can belong to a tenant that does not exist.
// - Rows written before this migration belong to tenants that were never recorded (in practice only the
//   default tenant, 00000000-0000-4000-8000-000000000001); each of them gets a tenant row first.
// The table list is the set of tenant-owned tables at version 2; it must not change.
const TENANT_OWNED_AT_V2 = [
  'members', 'studios', 'classes', 'class_bookings', 'class_waitlist', 'enrollments', 'tenant_users',
  'tenant_sessions', 'tenant_settings', 'access_passes', 'facility_assets', 'maintenance_tickets', 'orientation_requests'
];
const TENANTS = `
CREATE TABLE tenants (
  data jsonb NOT NULL,
  id uuid GENERATED ALWAYS AS ((data->>'id')::uuid) STORED,
  slug text GENERATED ALWAYS AS (data->>'slug') STORED NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (slug)
);

INSERT INTO tenants (data)
SELECT jsonb_build_object(
  'id', tenant_id::text,
  'slug', CASE WHEN tenant_id = '00000000-0000-4000-8000-000000000001' THEN 'studio'
               ELSE 'tenant-' || replace(tenant_id::text, '-', '') END,
  'name', CASE WHEN tenant_id = '00000000-0000-4000-8000-000000000001' THEN 'Default studio'
               ELSE 'Tenant ' || tenant_id::text END,
  'status', 'active',
  'createdAt', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
)
FROM (${TENANT_OWNED_AT_V2.map((table) => `SELECT tenant_id FROM ${table}`).join(' UNION ')}) AS existing;

${TENANT_OWNED_AT_V2.map((table) =>
  `ALTER TABLE ${table} ADD CONSTRAINT ${table}_tenant_fk FOREIGN KEY (tenant_id) REFERENCES tenants (id);`).join('\n')}
`;

export const MIGRATIONS: readonly Migration[] = [
  { version: 1, name: 'initial schema', sql: INITIAL_SCHEMA },
  { version: 2, name: 'tenants', sql: TENANTS }
];

// Tenant context: who is acting, and for which tenant. Every tenant-owned repository method takes one
// as its first argument (docs/solution-architecture.md §5.1), so data access cannot happen without a
// tenant scope. It is built from the server session, or for anonymous requests from the public route,
// never from a request body or query string.
//
// Milestone 6.3: tenants are stored (TenantRepository) and background jobs run once per tenant. HTTP
// requests still act for the default tenant until the tenant is resolved from the session or the public
// URL slug (/api/public/t/{slug}/...).

/** Pillar 8 Epic 8.3. */
export type TenantStatus = 'active' | 'suspended' | 'offboarding' | 'deleted';

export type UserRole = 'admin' | 'staff' | 'franchise-owner' | 'member';

export type Actor =
  | { readonly kind: 'user'; readonly userId: string; readonly role: UserRole }
  | { readonly kind: 'anonymous' }
  | { readonly kind: 'system'; readonly process: string };

export interface TenantContext {
  readonly tenantId: string;
  /** Set for location-scoped work once tenants have locations (milestone 6.3). */
  readonly locationId?: string;
  readonly actor: Actor;
}

/** The first tenant: it holds the data of the single-studio app that predates tenancy. */
export const DEFAULT_TENANT_ID = '00000000-0000-4000-8000-000000000001';
export const DEFAULT_TENANT_SLUG = 'studio';
export const DEFAULT_TENANT_NAME = 'Default studio';

export function userContext(user: { id: string; role: UserRole }): TenantContext {
  return { tenantId: DEFAULT_TENANT_ID, actor: { kind: 'user', userId: user.id, role: user.role } };
}

export function anonymousContext(): TenantContext {
  return { tenantId: DEFAULT_TENANT_ID, actor: { kind: 'anonymous' } };
}

/** For background jobs and startup tasks. Jobs run once per tenant, with that tenant's context. */
export function systemContext(process: string, tenantId = DEFAULT_TENANT_ID): TenantContext {
  return { tenantId, actor: { kind: 'system', process } };
}

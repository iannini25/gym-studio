// Tenant context: who is acting, and for which tenant. Every tenant-owned repository method takes one
// as its first argument (docs/solution-architecture.md §5.1), so data access cannot happen without a
// tenant scope. It is built from the server session, or for anonymous requests from the public route,
// never from a request body or query string.
//
// Milestone 6.1: one default tenant exists. Milestone 6.3 adds the tenants table and resolves the
// tenant from the session or the public URL slug (/api/public/t/{slug}/...).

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

/** The single tenant that holds all of today's data. Milestone 6.3 makes it the first real tenant. */
export const DEFAULT_TENANT_ID = '00000000-0000-4000-8000-000000000001';

export function userContext(user: { id: string; role: UserRole }): TenantContext {
  return { tenantId: DEFAULT_TENANT_ID, actor: { kind: 'user', userId: user.id, role: user.role } };
}

export function anonymousContext(): TenantContext {
  return { tenantId: DEFAULT_TENANT_ID, actor: { kind: 'anonymous' } };
}

/** For background jobs and startup tasks. In 6.3, jobs run once per tenant with that tenant's context. */
export function systemContext(process: string): TenantContext {
  return { tenantId: DEFAULT_TENANT_ID, actor: { kind: 'system', process } };
}

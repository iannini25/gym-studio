import { repositories } from './application/persistence.js';
import { systemContext } from './application/tenancy.js';
import { reconcileMemberLifecycle } from './membership.js';

// Runs at startup and every 60 s, once per tenant with that tenant's context. A tenant that fails is
// logged and retried on the next run; it does not stop the other tenants.
export async function processMembershipLifecycle(): Promise<void> {
  const { tenants, members } = repositories();
  for (const tenant of await tenants.list()) {
    const ctx = systemContext('membership-lifecycle', tenant.id);
    try {
      for (const member of await members.list(ctx)) {
        const updated = reconcileMemberLifecycle(member);
        if (updated !== member) {
          await members.save(ctx, updated);
        }
      }
    } catch (error) {
      console.error(`Failed to process scheduled membership lifecycle changes for tenant ${tenant.id}`, error);
    }
  }
}

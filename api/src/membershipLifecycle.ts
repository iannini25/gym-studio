import { repositories } from './application/persistence.js';
import { systemContext } from './application/tenancy.js';
import { reconcileMemberLifecycle } from './membership.js';

// Runs at startup and every 60 s. In milestone 6.3 it runs once per tenant, with that tenant's context.
export async function processMembershipLifecycle(): Promise<void> {
  const ctx = systemContext('membership-lifecycle');
  const { members } = repositories();
  for (const member of await members.list(ctx)) {
    const updated = reconcileMemberLifecycle(member);
    if (updated !== member) {
      await members.save(ctx, updated);
    }
  }
}

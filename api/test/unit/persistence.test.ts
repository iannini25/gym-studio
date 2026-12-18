// The persistence ports' registry and the tenant contexts. The guarantees every adapter shares are tested
// by the repository contract suite (test/contract/).
import { describe, expect, it } from 'vitest';
import { getPersistence, repositories, setPersistence, unitOfWork } from '../../src/application/persistence.js';
import { anonymousContext, DEFAULT_TENANT_ID, systemContext, userContext } from '../../src/application/tenancy.js';
import { createMemoryPersistence } from '../../src/infrastructure/persistence/memory/index.js';

const ctx = systemContext('test');

describe('the persistence registry', () => {
  // Runs first: nothing in this worker has registered an adapter yet.
  it('refuses data access before the composition root registers an adapter', () => {
    const message = 'Persistence is not configured: the composition root must call setPersistence() first';
    expect(() => getPersistence()).toThrow(message);
    expect(() => repositories()).toThrow(message);
    expect(() => unitOfWork()).toThrow(message);
  });
});

describe('tenant contexts', () => {
  it('scope users, anonymous requests, and jobs to the default tenant', () => {
    expect(userContext({ id: 'USR-1', role: 'staff' })).toEqual({
      tenantId: DEFAULT_TENANT_ID,
      actor: { kind: 'user', userId: 'USR-1', role: 'staff' }
    });
    expect(anonymousContext()).toEqual({ tenantId: DEFAULT_TENANT_ID, actor: { kind: 'anonymous' } });
    expect(ctx).toEqual({ tenantId: DEFAULT_TENANT_ID, actor: { kind: 'system', process: 'test' } });
  });

  it('scope a job to the tenant it runs for', () => {
    const tenantId = '00000000-0000-4000-8000-0000000000b2';
    expect(systemContext('job', tenantId)).toEqual({ tenantId, actor: { kind: 'system', process: 'job' } });
  });
});

describe('a registered adapter', () => {
  it('is what the registry hands out', () => {
    const persistence = createMemoryPersistence();
    setPersistence(persistence);
    expect(getPersistence()).toBe(persistence);
    expect(repositories()).toBe(persistence.repositories);
    expect(unitOfWork()).toBe(persistence.unitOfWork);
  });
});

// The persistence ports' registry and the NeDB adapter's own guarantees, tested directly: the tenant
// guard, keeping NeDB's `_id` out of domain records, the retired license store, and the ordering of
// units of work. Route-level behavior of every repository is covered through the API suites.
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { getPersistence, repositories, setPersistence, unitOfWork } from '../../src/application/persistence.js';
import { anonymousContext, DEFAULT_TENANT_ID, systemContext, userContext, type TenantContext } from '../../src/application/tenancy.js';
import { createNedbPersistence, type NedbPersistence } from '../../src/infrastructure/persistence/nedb/index.js';
import type { Member } from '../../src/types.js';

const ctx = systemContext('test');
const otherTenant: TenantContext = { ...ctx, tenantId: 'another-tenant' };

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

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
});

describe('the NeDB adapter', () => {
  let persistence: NedbPersistence;

  beforeAll(async () => {
    // Inside the run's temporary root, which scripts/vitest.mjs removes after all workers exit.
    const dataDir = await mkdtemp(path.join(process.env.GYM_API_TEST_TMP ?? tmpdir(), 'ports-'));
    persistence = createNedbPersistence({ dataDir });
    await persistence.init();
    setPersistence(persistence);
  });

  it('is what the registry hands out once registered', () => {
    expect(getPersistence()).toBe(persistence);
    expect(repositories()).toBe(persistence.repositories);
    expect(unitOfWork()).toBe(persistence.unitOfWork);
    expect(persistence).toMatchObject({ name: 'NeDB', description: 'NeDB document database' });
  });

  it('refuses a context for any tenant other than the one it holds', async () => {
    const message = 'The NeDB adapter holds only the default tenant; tenant another-tenant is not available';
    await expect(persistence.repositories.members.list(otherTenant)).rejects.toThrow(message);
    await expect(persistence.repositories.settings.getBranding(otherTenant)).rejects.toThrow(message);
    await expect(persistence.unitOfWork.run(otherTenant, async () => 'ran')).rejects.toThrow(message);
  });

  it('keeps NeDB _id values out of records, in both directions', async () => {
    const { members } = persistence.repositories;
    const member = { id: 'MEM-PORTS', name: 'Ports', _id: 'caller-chosen' } as unknown as Member;
    await members.insert(ctx, member);
    const stored = await persistence.stores.members.findOneAsync({ id: 'MEM-PORTS' });
    expect(stored._id).toEqual(expect.any(String));
    expect(stored._id).not.toBe('caller-chosen');
    expect(await members.findById(ctx, 'MEM-PORTS')).toEqual({ id: 'MEM-PORTS', name: 'Ports' });
    expect(await members.list(ctx)).toEqual([{ id: 'MEM-PORTS', name: 'Ports' }]);

    // Saving a record that carries an _id neither fails nor changes the stored one.
    await members.save(ctx, { ...member, name: 'Renamed' });
    expect((await persistence.stores.members.findOneAsync({ id: 'MEM-PORTS' }))._id).toBe(stored._id);
    expect(await members.findById(ctx, 'MEM-PORTS')).toEqual({ id: 'MEM-PORTS', name: 'Renamed' });
  });

  it('stores the retired license records deployment-wide', async () => {
    const { license } = persistence.repositories;
    expect(await license.getLegacyLicense()).toBeNull();
    expect(await license.getSignedLicense()).toBeNull();

    await license.saveLegacyLicense({ sku: 'GROWTH' });
    await license.saveSignedLicense({ payload: { licenseId: 'L1' }, signature: 'sig' }, '2026-12-15T00:00:00.000Z');
    expect(await license.getLegacyLicense()).toEqual({ sku: 'GROWTH' });
    expect(await license.getSignedLicense()).toEqual({ payload: { licenseId: 'L1' }, signature: 'sig' });
    expect(await persistence.stores.config.findOneAsync({ key: 'signed-license' }))
      .toMatchObject({ importedAt: '2026-12-15T00:00:00.000Z' });
  });

  it('runs units of work one at a time, in order, with transaction-bound repositories', async () => {
    const events: string[] = [];
    const firstMayFinish = deferred();
    const first = persistence.unitOfWork.run(ctx, async (repos) => {
      expect(repos).toBe(persistence.repositories);
      events.push('first started');
      await firstMayFinish.promise;
      events.push('first finished');
      return 1;
    });
    const second = persistence.unitOfWork.run(ctx, async () => {
      events.push('second started');
      return 2;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(events).toEqual(['first started']);
    firstMayFinish.resolve();
    expect(await Promise.all([first, second])).toEqual([1, 2]);
    expect(events).toEqual(['first started', 'first finished', 'second started']);
  });

  it('releases the next unit of work when one fails', async () => {
    await expect(persistence.unitOfWork.run(ctx, async () => {
      throw new Error('work failed');
    })).rejects.toThrow('work failed');
    expect(await persistence.unitOfWork.run(ctx, async () => 'next')).toBe('next');
  });
});

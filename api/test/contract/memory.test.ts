// The repository contract suite on the in-memory adapter: multi-tenant, with transactions.
import { describe } from 'vitest';
import { createMemoryPersistence } from '../../src/infrastructure/persistence/memory/index.js';
import { repositoryContract } from './repository-contract.js';

describe('repository contract: in-memory adapter', () => {
  repositoryContract({
    create: async () => createMemoryPersistence(),
    rollsBack: true,
    multiTenant: true
  });
});

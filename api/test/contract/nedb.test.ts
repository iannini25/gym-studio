// The repository contract suite on the NeDB adapter, which holds one tenant and cannot roll back. It runs
// until milestone 6.2 retires NeDB, so the guarantees the routes rely on today are checked on both adapters.
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe } from 'vitest';
import { createNedbPersistence } from '../../src/infrastructure/persistence/nedb/index.js';
import { repositoryContract } from './repository-contract.js';

describe('repository contract: NeDB adapter', () => {
  repositoryContract({
    // A new data directory for every test, inside the run's temporary root (removed by scripts/vitest.mjs).
    create: async () => createNedbPersistence({ dataDir: await mkdtemp(path.join(process.env.GYM_API_TEST_TMP ?? tmpdir(), 'contract-')) }),
    rollsBack: false,
    multiTenant: false
  });
});

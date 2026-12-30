import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { FalkorGraphDatabase, loadConfig, type FalkorConfig, type GraphStore, type PrdmConfig } from '@prdm/core';
import { assertDbAllowed } from './guard.js';

const PROJECT_ROOT = resolve(import.meta.dirname, '../../..');

/**
 * The shared `falkordb-test` instance, from the real environment or the repo's `.env`. Each run and each worker
 * writes its graphs under a namespace of its own, so they never see each other's.
 */
export function testFalkorConfig(env: NodeJS.ProcessEnv = process.env, envFile: string = join(PROJECT_ROOT, '.env')): FalkorConfig {
  const all = { ...(existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')) : {}), ...env };
  if (!all.FALKORDB_PASSWORD) throw new Error('FALKORDB_PASSWORD is not set (see .env.example)');
  const port = Number(all.PRDM_FALKORDB_TEST_PORT || 6380);
  if (port === Number(all.PRDM_FALKORDB_PORT || 6379)) throw new Error('refusing to run destructive tests against the development FalkorDB instance');
  const namespace = `${all.PRDM_TEST_RUN || `p${process.pid}`}_${all.VITEST_POOL_ID || all.TEST_PARALLEL_INDEX || '0'}`;
  return { host: '127.0.0.1', port, password: all.FALKORDB_PASSWORD, namespace };
}

/** The environment a process needs to reach the test graphs, for the servers and CLIs tests spawn. */
export function testFalkorEnv(config: FalkorConfig = testFalkorConfig()): Record<string, string> {
  return {
    FALKORDB_HOST: config.host,
    PRDM_FALKORDB_PORT: String(config.port),
    FALKORDB_PASSWORD: config.password,
    FALKORDB_GRAPH_NAMESPACE: config.namespace ?? '',
  };
}

export function testConfig(root: string): PrdmConfig {
  return loadConfig(root, testFalkorEnv());
}

export interface TestDb {
  db: FalkorGraphDatabase;
  store: GraphStore;
}

/** Connects to the test graph store and returns a store for `config.project`, cleared of any leftovers. */
export async function openTestDb(config: PrdmConfig): Promise<TestDb> {
  assertDbAllowed();
  const db = FalkorGraphDatabase.connect(config.falkor);
  try {
    await db.verify();
  } catch (err) {
    await db.close();
    throw new Error(`FalkorDB test instance unreachable at ${config.falkor.host}:${config.falkor.port}; run "npm run test:services" (${(err as Error).message})`);
  }
  const store = db.forProject(config.project);
  await store.clear();
  return { db, store };
}

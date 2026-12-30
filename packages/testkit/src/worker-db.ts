/**
 * Points this process at the Postgres database of one parallel worker (`<name>_w<slot>`, created by
 * `npm run test:services`). The graph needs nothing: `testFalkorConfig` already gives each worker its own
 * namespace. No-op unless `PRDM_TEST_DB_SLOTS` is above 1, which `scripts/run-db-tests.mjs` sets.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const ENV_FILE = join(import.meta.dirname, '../../..', '.env');

/** @param slot 1-based */
export function useWorkerDb(slot: number): void {
  const slots = Number(process.env.PRDM_TEST_DB_SLOTS ?? 1);
  if (!(slots > 1)) return;
  if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
  if (!(slot >= 1 && slot <= slots)) throw new Error(`no test database for worker ${slot}: PRDM_TEST_DB_SLOTS is ${slots}`);

  for (const name of ['DATABASE_TEST_URL', 'DATABASE_TEST_MIGRATION_URL']) {
    const value = process.env[name];
    if (!value) throw new Error(`${name} must be set`);
    const url = new URL(value);
    // A reused process keeps its env, so this may run again over its own result.
    url.pathname = `${url.pathname.replace(/_w\d+$/, '')}_w${slot}`;
    process.env[name] = url.toString();
  }
}

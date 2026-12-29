/**
 * Points this process at the databases of one parallel worker: its own Neo4j instance and its own Postgres
 * database (`<name>_w<slot>`, created by `npm run test:services`). No-op unless `PRDM_TEST_NEO4J_URIS` lists
 * one URI per worker, comma separated — what `scripts/run-db-tests.mjs` sets when the instances are up.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const ENV_FILE = join(import.meta.dirname, '../../..', '.env');

/** @param slot 1-based */
export function useWorkerDb(slot: number): void {
  const uris = process.env.PRDM_TEST_NEO4J_URIS?.split(',').filter(Boolean) ?? [];
  if (uris.length === 0) return;
  if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

  const uri = uris[slot - 1];
  if (!uri) throw new Error(`no test Neo4j for worker ${slot}: PRDM_TEST_NEO4J_URIS has ${uris.length}`);
  process.env.NEO4J_TEST_URI = uri;

  for (const name of ['DATABASE_TEST_URL', 'DATABASE_TEST_MIGRATION_URL']) {
    const value = process.env[name];
    if (!value) throw new Error(`${name} must be set`);
    const url = new URL(value);
    // A reused process keeps its env, so this may run again over its own result.
    url.pathname = `${url.pathname.replace(/_w\d+$/, '')}_w${slot}`;
    process.env[name] = url.toString();
  }
}

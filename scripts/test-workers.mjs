/**
 * The Docker-facing half of `test-workers-lib.mjs`: asks the test Postgres which worker databases exist.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import { detectDbWorkers, repoEnv } from './test-workers-lib.mjs';

export const ROOT = resolve(import.meta.dirname, '..');

const ENV_FILE = resolve(ROOT, '.env');

/** The environment completed with `.env`, as a copy: what runs next decides for itself what to load. */
export function testEnv() {
  return repoEnv(process.env, existsSync(ENV_FILE) ? readFileSync(ENV_FILE, 'utf8') : '');
}

/**
 * @template T
 * @param {NodeJS.ProcessEnv} env
 * @param {string} database
 * @param {(client: import('pg').Client) => Promise<T>} use
 */
export async function withTestPostgres(env, database, use) {
  const url = new URL(env.DATABASE_TEST_MIGRATION_URL ?? '');
  url.pathname = `/${database}`;
  const client = new pg.Client({ connectionString: url.toString(), connectionTimeoutMillis: 3000 });
  await client.connect();
  try {
    return await use(client);
  } finally {
    await client.end();
  }
}

/** @param {NodeJS.ProcessEnv} env */
export function testDatabaseName(env) {
  return new URL(env.DATABASE_TEST_MIGRATION_URL ?? '').pathname.slice(1);
}

/** How many workers a `db` run can use right now. */
export async function availableDbWorkers() {
  const env = testEnv();
  return detectDbWorkers({
    env,
    listDatabases: () =>
      withTestPostgres(env, testDatabaseName(env), async (client) => (await client.query('SELECT datname FROM pg_database')).rows.map((row) => row.datname)),
  });
}

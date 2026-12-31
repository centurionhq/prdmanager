import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import { assertDbAllowed } from './guard.js';

const PROJECT_ROOT = resolve(import.meta.dirname, '../../..');
const ROOT_ENV_FILE = resolve(PROJECT_ROOT, '.env');

export interface PgTestConfig {
  /** `prdm_owner` credentials: runs migrations and truncation (SDD-006 §Aislamiento, never `prdm_app`). */
  migrationUrl: string;
  /** `prdm_app` credentials: what the server connects as. */
  appUrl: string;
}

/**
 * Reads `DATABASE_TEST_MIGRATION_URL`/`DATABASE_TEST_URL` (`docker compose --profile test up -d
 * postgres-test`), refusing to run if either one is missing or equals the corresponding development URL:
 * these tests truncate every table.
 */
export function testPgConfig(): PgTestConfig {
  // loadEnvFile never overrides variables already set in the real environment.
  if ((!process.env.DATABASE_TEST_MIGRATION_URL || !process.env.DATABASE_TEST_URL) && existsSync(ROOT_ENV_FILE)) {
    process.loadEnvFile(ROOT_ENV_FILE);
  }
  const migrationUrl = process.env.DATABASE_TEST_MIGRATION_URL;
  const appUrl = process.env.DATABASE_TEST_URL;
  if (!migrationUrl || !appUrl) {
    throw new Error('DATABASE_TEST_MIGRATION_URL and DATABASE_TEST_URL must be set (see .env.example); run "docker compose --profile test up -d postgres-test"');
  }
  if (migrationUrl === process.env.DATABASE_MIGRATION_URL || appUrl === process.env.DATABASE_URL) {
    throw new Error('refusing to run destructive tests against the development Postgres instance');
  }
  return { migrationUrl, appUrl };
}

export interface PgTestDb {
  /** `prdm_owner` pool: fixtures and catalog assertions, past row level security. */
  ownerPool: pg.Pool;
  close(): Promise<void>;
}

/** `prdm-server migrate`, with the binary `scripts/run-db-tests.mjs` built. */
function migrate(migrationUrl: string): void {
  const bin = process.env.PRDM_GATEWAY_BIN || resolve(PROJECT_ROOT, process.env.CARGO_TARGET_DIR || 'target', 'debug/prdm-server');
  if (!existsSync(bin)) throw new Error(`${bin} not found; run "cargo build -p prdm-server" first`);
  execFileSync(bin, ['--env-file', '/dev/null', 'migrate'], { env: { PATH: process.env.PATH, DATABASE_MIGRATION_URL: migrationUrl }, stdio: ['ignore', 'ignore', 'pipe'] });
}

/** Migrates the test database and empties whatever the previous run left behind. */
export async function openTestPg(config: PgTestConfig = testPgConfig()): Promise<PgTestDb> {
  assertDbAllowed();
  migrate(config.migrationUrl);
  const ownerPool = new pg.Pool({ connectionString: config.migrationUrl });
  await truncateAll(ownerPool);
  return { ownerPool, close: () => ownerPool.end() };
}

/**
 * Truncates every table of the `public` schema; the migration bookkeeping lives in the `drizzle` schema.
 * In `pg_class.oid` order: `TRUNCATE` locks in the order it lists, and every writer of more than one of
 * these tables has to take them in this same order or deadlock against it.
 */
export async function truncateAll(pool: pg.Pool): Promise<void> {
  const { rows } = await pool.query<{ tablename: string }>(
    `SELECT c.relname AS tablename
     FROM pg_catalog.pg_class c
     JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'r'
     ORDER BY c.oid`,
  );
  if (rows.length === 0) return;
  await pool.query(`TRUNCATE TABLE ${rows.map((row) => `"public"."${row.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`);
}

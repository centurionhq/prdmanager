/**
 * Parallel test runs: how many workers, and which databases each one uses. Pure functions, tested by
 * `packages/server/tests/unit/test-workers.test.ts`; the probes that touch Docker services live in
 * `test-workers.mjs`.
 *
 * `db`-project tests (and the Playwright journey) wipe the Postgres database they use, so they only run in
 * parallel with one database per worker: worker n's is `<name>_w<n>`. The graph is one shared FalkorDB, where
 * every worker writes under a namespace of its own (`@prdm/testkit` `testFalkorConfig`).
 */
import { parseEnv } from 'node:util';

export const MAX_DB_WORKERS = 8;
const DEFAULT_MAX_DB_WORKERS = 6;
const MAX_UNIT_WORKERS = 6;
const MAX_E2E_WORKERS = 4;

/**
 * The environment as the repo's `.env` completes it: the real environment wins, and neither is modified.
 *
 * @param {NodeJS.ProcessEnv} env
 * @param {string} dotenv contents of `.env` ('' without one)
 * @returns {NodeJS.ProcessEnv}
 */
export function repoEnv(env, dotenv) {
  return { ...parseEnv(dotenv), ...env };
}

/** @param {string | undefined} value */
function positiveInteger(value) {
  return /^[1-9]\d*$/.test(value ?? '') ? Number(value) : null;
}

/**
 * How many worker databases `npm run test:services` creates.
 *
 * @param {NodeJS.ProcessEnv} env
 * @param {number} cores
 */
export function defaultDbWorkers(env, cores) {
  const override = positiveInteger(env.PRDM_TEST_DB_WORKERS);
  if (override) return Math.min(override, MAX_DB_WORKERS);
  return Math.max(1, Math.min(cores - 2, DEFAULT_MAX_DB_WORKERS));
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @param {number} cores
 */
export function unitWorkerCount(env, cores) {
  const override = positiveInteger(env.PRDM_TEST_UNIT_WORKERS);
  if (override) return override;
  if (env.CI) return 1;
  return Math.max(1, Math.min(cores - 2, MAX_UNIT_WORKERS));
}

/**
 * Workers for the `db` project in this Vitest invocation: one per database in `PRDM_TEST_DB_SLOTS`, but only
 * when nothing else can run in it. Unit and `db` workers share `VITEST_POOL_ID` slots, so in a mixed run (plain
 * `vitest run`, `npm run coverage`) two `db` files could land on the same database.
 *
 * @param {string[]} argv
 * @param {NodeJS.ProcessEnv} env
 */
export function dbWorkersForInvocation(argv, env) {
  const projects = argv.flatMap((arg, i) => {
    if (arg === '--project') return [argv[i + 1]];
    return arg.startsWith('--project=') ? [arg.slice('--project='.length)] : [];
  });
  if (projects.length === 0 || projects.some((project) => project !== 'db')) return 1;
  return positiveInteger(env.PRDM_TEST_DB_SLOTS) ?? 1;
}

/**
 * @param {string} databaseUrl
 * @param {number} slot 1-based
 */
export function workerDatabaseName(databaseUrl, slot) {
  return `${new URL(databaseUrl).pathname.slice(1)}_w${slot}`;
}

/**
 * The workers a `db` run can use right now: one per consecutive worker database that exists; 1 means serial,
 * which needs nothing beyond the usual test services. Never throws for a service that is down: the tests then
 * report the problem themselves.
 *
 * @param {{ env: NodeJS.ProcessEnv, listDatabases: () => Promise<string[]> }} options
 * @returns {Promise<number>}
 */
export async function detectDbWorkers({ env, listDatabases }) {
  const explicit = positiveInteger(env.PRDM_TEST_DB_SLOTS);
  if (explicit) return explicit;

  const limit = Math.min(positiveInteger(env.PRDM_TEST_DB_WORKERS) ?? MAX_DB_WORKERS, MAX_DB_WORKERS);
  const databaseUrl = env.DATABASE_TEST_MIGRATION_URL;
  if (limit < 2 || !databaseUrl) return 1;

  let databases;
  try {
    databases = new Set(await listDatabases());
  } catch {
    return 1;
  }

  let slots = 0;
  while (slots < limit && databases.has(workerDatabaseName(databaseUrl, slots + 1))) slots += 1;
  return Math.max(1, slots);
}

/** @param {number} workers */
export function e2eWorkerCount(workers) {
  return Math.max(1, Math.min(workers, MAX_E2E_WORKERS));
}

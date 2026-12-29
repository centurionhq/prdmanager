/**
 * Parallel test runs: how many workers, and which databases each one uses. Pure functions, tested by
 * `packages/server/tests/unit/test-workers.test.ts`; the probes that touch Docker services live in
 * `test-workers.mjs`.
 *
 * `db`-project tests (and the Playwright journey) wipe the databases they use, so they only run in parallel
 * with one Neo4j instance and one Postgres database per worker. Worker 1 keeps `neo4j-test`; workers 2..N are
 * the `neo4j-test-<n>` services of `docker-compose.yml`. Worker n's Postgres database is `<name>_w<n>`.
 */
import { parseEnv } from 'node:util';

/** How many instances `docker-compose.yml` declares (`neo4j-test` plus `neo4j-test-2` to `-8`). */
export const MAX_DB_WORKERS = 8;
/** Past this the measured gain flattens out. */
const DEFAULT_MAX_DB_WORKERS = 6;
const MAX_UNIT_WORKERS = 6;
const MAX_E2E_WORKERS = 4;

const GiB = 1024 ** 3;
/** Peak measured for a `neo4j-test-<n>` under load (512m heap + 128m page cache, plus the JVM). */
const NEO4J_BYTES = 1.6 * GiB;
/** Left for the test processes themselves and whatever else the machine serves. */
const RESERVED_BYTES = 6 * GiB;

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
 * How many instances `npm run test:services` should have running: `neo4j-test`, already up and so already out
 * of `availableBytes`, plus the extra ones that fit.
 *
 * @param {{ env: NodeJS.ProcessEnv, availableBytes: number, running?: number }} options `running` counts the
 *   extra instances already up: their memory is missing from `availableBytes` but is theirs to keep.
 */
export function defaultDbWorkers({ env, availableBytes, running = 0 }) {
  const override = positiveInteger(env.PRDM_TEST_DB_WORKERS);
  if (override) return Math.min(override, MAX_DB_WORKERS);
  const fitting = Math.floor((availableBytes + running * NEO4J_BYTES - RESERVED_BYTES) / NEO4J_BYTES);
  return Math.max(1, Math.min(1 + fitting, DEFAULT_MAX_DB_WORKERS));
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

/** @param {NodeJS.ProcessEnv} env */
function explicitUris(env) {
  return env.PRDM_TEST_NEO4J_URIS?.split(',').filter(Boolean) ?? [];
}

/**
 * Workers for the `db` project in this Vitest invocation: one per instance in `PRDM_TEST_NEO4J_URIS`, but only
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
  return Math.max(1, explicitUris(env).length);
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @param {number} slot 1-based
 */
export function workerNeo4jUri(env, slot) {
  if (slot === 1) return env.NEO4J_TEST_URI ?? 'neo4j://127.0.0.1:7688';
  return `neo4j://127.0.0.1:${env.PRDM_NEO4J_WORKER_PORT_PREFIX ?? '770'}${slot}`;
}

/**
 * @param {string} databaseUrl
 * @param {number} slot 1-based
 */
export function workerDatabaseName(databaseUrl, slot) {
  return `${new URL(databaseUrl).pathname.slice(1)}_w${slot}`;
}

/**
 * The instances a `db` run can use right now: consecutive slots that answer and have their database. Fewer than
 * two means serial (`[]`), which needs nothing beyond the usual test services. Never throws for a service that
 * is down: running serially is always possible, and then reports the problem itself.
 *
 * @param {{
 *   env: NodeJS.ProcessEnv,
 *   probeNeo4j: (uri: string) => Promise<boolean>,
 *   listDatabases: () => Promise<string[]>,
 * }} options
 * @returns {Promise<string[]>}
 */
export async function detectDbWorkers({ env, probeNeo4j, listDatabases }) {
  const explicit = explicitUris(env);
  if (explicit.length > 0) return explicit;

  const limit = Math.min(positiveInteger(env.PRDM_TEST_DB_WORKERS) ?? MAX_DB_WORKERS, MAX_DB_WORKERS);
  const databaseUrl = env.DATABASE_TEST_MIGRATION_URL;
  if (limit < 2 || !databaseUrl) return [];

  let databases;
  try {
    databases = new Set(await listDatabases());
  } catch {
    return [];
  }

  const uris = [];
  for (let slot = 1; slot <= limit; slot += 1) {
    const uri = workerNeo4jUri(env, slot);
    if (!databases.has(workerDatabaseName(databaseUrl, slot)) || !(await probeNeo4j(uri))) break;
    uris.push(uri);
  }
  return uris.length > 1 ? uris : [];
}

/** @param {string[]} uris */
export function e2eWorkerCount(uris) {
  return Math.max(1, Math.min(uris.length, MAX_E2E_WORKERS));
}

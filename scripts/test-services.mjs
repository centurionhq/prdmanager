#!/usr/bin/env node
/**
 * PRD-008 §4.2 (WO-401): `npm run test:services`. Brings up `falkordb-test` and `postgres-test`, waits for
 * their healthchecks and creates one Postgres database per parallel worker (`PRDM_TEST_DB_WORKERS` overrides
 * how many).
 *
 * Idempotent, and never recreates a running container (`--no-recreate`): another checkout's test run may be
 * using it. Postgres lives on `tmpfs`: this script recreates what a restart of the container loses.
 *
 * Usage: node scripts/test-services.mjs        start
 *        node scripts/test-services.mjs stop   remove the two containers
 */
import { spawnSync } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { ROOT, testDatabaseName, testEnv, withTestPostgres } from './test-workers.mjs';
import { defaultDbWorkers, workerDatabaseName } from './test-workers-lib.mjs';

const SERVICES = ['falkordb-test', 'postgres-test'];
// docker compose reads .env by itself; this copy is for the database setup.
const env = testEnv();

/** @param {string[]} args */
function compose(args) {
  const result = spawnSync('docker', ['compose', '--profile', 'test', ...args], {
    cwd: ROOT,
    stdio: 'inherit',
    env: process.env,
  });
  if (result.error) console.error(`test:services: failed to run docker compose (${result.error.message})`);
  return result.status ?? 1;
}

async function createWorkerDatabases(count) {
  const url = env.DATABASE_TEST_MIGRATION_URL;
  if (url === env.DATABASE_MIGRATION_URL) throw new Error('DATABASE_TEST_MIGRATION_URL points at the development database');
  for (let slot = 1; slot <= count; slot += 1) {
    const name = workerDatabaseName(url, slot);
    const exists = await withTestPostgres(env, testDatabaseName(env), async (client) => {
      const found = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
      if (found.rowCount) return true;
      await client.query(`CREATE DATABASE "${name}"`);
      return false;
    });
    // The grants of docker/postgres/init/01-roles.sh, repeated on every run so an interrupted one heals.
    await withTestPostgres(env, name, async (client) => {
      await client.query(`REVOKE ALL PRIVILEGES ON DATABASE "${name}" FROM PUBLIC`);
      await client.query(`GRANT CONNECT ON DATABASE "${name}" TO prdm_app`);
      await client.query('GRANT USAGE ON SCHEMA public TO prdm_app');
    });
    if (!exists) console.log(`test:services: created database ${name}.`);
  }
}

async function start() {
  const status = compose(['up', '-d', '--wait', '--no-recreate', ...SERVICES]);
  if (status !== 0) {
    console.error('test:services: falkordb-test and/or postgres-test did not become healthy in time.');
    process.exit(status);
  }

  const workers = defaultDbWorkers(env, availableParallelism());
  if (workers < 2) {
    console.log('test:services: falkordb-test and postgres-test are up and healthy; tests with databases will run serially.');
    return;
  }

  try {
    await createWorkerDatabases(workers);
  } catch (err) {
    console.error(`test:services: the worker databases are not ready (${err.message}). Tests still run, serially.`);
    process.exit(1);
  }
  console.log(`test:services: up and healthy, ${workers} databases for parallel runs.`);
}

if (process.argv[2] === 'stop') process.exit(compose(['rm', '--stop', '--force', ...SERVICES]));
await start();

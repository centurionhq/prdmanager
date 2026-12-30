#!/usr/bin/env node
/**
 * PRD-008 §4.2 (WO-401): `npm run test:services`. Brings up the local test containers and waits for their
 * healthchecks: `neo4j-test`, `falkordb-test` and `postgres-test`, plus one extra Neo4j (`neo4j-test-2`...) and one Postgres
 * database per parallel worker, as many as the available memory allows (`PRDM_TEST_DB_WORKERS` overrides).
 *
 * Idempotent, and never recreates a running container (`--no-recreate`): another checkout's test run may be
 * using it. After changing a test service in `docker-compose.yml`, run `npm run test:services:stop -- --all`.
 *
 * Both Postgres and the worker instances live on `tmpfs`: nothing survives a restart of the container, and
 * this script recreates what is missing.
 *
 * Usage: node scripts/test-services.mjs              start
 *        node scripts/test-services.mjs stop [--all]  remove the extra instances (--all: the two base ones too)
 */
import { spawnSync } from 'node:child_process';
import { freemem } from 'node:os';
import { probeNeo4j, ROOT, testDatabaseName, testEnv, withTestPostgres } from './test-workers.mjs';
import { defaultDbWorkers, MAX_DB_WORKERS, workerDatabaseName, workerNeo4jUri } from './test-workers-lib.mjs';

const BASE_SERVICES = ['neo4j-test', 'falkordb-test', 'postgres-test'];
// docker compose reads .env by itself; this copy is for the probes and the database setup.
const env = testEnv();

/** @param {number} last */
const extraServices = (last) => Array.from({ length: last - 1 }, (_, i) => `neo4j-test-${i + 2}`);

/** @param {string[]} args */
function compose(args) {
  const result = spawnSync('docker', ['compose', '--profile', 'test', '--profile', 'test-workers', ...args], {
    cwd: ROOT,
    stdio: 'inherit',
    env: process.env,
  });
  if (result.error) console.error(`test:services: failed to run docker compose (${result.error.message})`);
  return result.status ?? 1;
}

const up = (services) => compose(['up', '-d', '--wait', '--no-recreate', ...services]);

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
  const status = up(BASE_SERVICES);
  if (status !== 0) {
    console.error('test:services: neo4j-test, falkordb-test and/or postgres-test did not become healthy in time.');
    process.exit(status);
  }

  const running = (await Promise.all(extraServices(MAX_DB_WORKERS).map((_, i) => probeNeo4j(workerNeo4jUri(env, i + 2), env)))).filter(Boolean).length;
  const workers = defaultDbWorkers({ env, availableBytes: freemem(), running });
  if (workers < 2) {
    console.log('test:services: neo4j-test, falkordb-test and postgres-test are up and healthy; tests with databases will run serially.');
    return;
  }

  try {
    if (up(extraServices(workers)) !== 0) throw new Error('an extra Neo4j instance did not become healthy in time');
    await createWorkerDatabases(workers);
  } catch (err) {
    console.error(`test:services: parallel test instances are not ready (${err.message}). The base ones are: tests still run, serially where needed.`);
    process.exit(1);
  }
  console.log(`test:services: up and healthy, ${workers} Neo4j instances and databases for parallel runs.`);
  console.log('test:services: "npm run test:services:stop" frees the extra instances\' memory.');
}

const [command, flag] = process.argv.slice(2);
if (command === 'stop') {
  process.exit(compose(['rm', '--stop', '--force', ...extraServices(MAX_DB_WORKERS), ...(flag === '--all' ? BASE_SERVICES : [])]));
}
await start();

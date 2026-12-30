#!/usr/bin/env node
/**
 * Runs the Rust tests that need databases (`#[ignore]`d for a plain `cargo test`) against what
 * `npm run test:services` left running, and drops what they created.
 *
 * Usage: node scripts/run-rust-db-tests.mjs [test target...]   no target: all of them
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { dropRunGraphs, ROOT, testDatabaseName, testEnv, withTestPostgres } from './test-workers.mjs';

const TESTS = resolve(ROOT, 'crates', 'server', 'tests');
/** Its ignored test measures memory, alone; it uses no database. */
const MEASUREMENTS = ['collab_corpus'];
/** They compare with the code of `packages/server`. */
const NEED_NODE_SERVER = ['auth_shared', 'design_routes', 'engine', 'graph', 'public_site'];

const withDatabase = readdirSync(TESTS)
  .filter((name) => name.endsWith('.rs') && readFileSync(resolve(TESTS, name), 'utf8').includes('#[ignore'))
  .map((name) => name.slice(0, -3))
  .filter((name) => !MEASUREMENTS.includes(name));

const asked = process.argv.slice(2);
let targets = withDatabase.filter((name) => asked.length === 0 || asked.includes(name));
if (!existsSync(resolve(ROOT, 'packages', 'server', 'package.json'))) {
  const skipped = targets.filter((name) => NEED_NODE_SERVER.includes(name));
  if (skipped.length) console.warn(`WARNING: without packages/server, these are SKIPPED: ${skipped.join(', ')}.`);
  targets = targets.filter((name) => !NEED_NODE_SERVER.includes(name));
}
if (targets.length === 0) process.exit(0);

const env = testEnv();
const { DATABASE_TEST_MIGRATION_URL: owner, DATABASE_TEST_URL: app, FALKORDB_PASSWORD: password } = env;
if (!owner || !app || !password) {
  console.error('DATABASE_TEST_MIGRATION_URL, DATABASE_TEST_URL and FALKORDB_PASSWORD must be set (see .env.example).');
  process.exit(1);
}
if (owner === env.DATABASE_MIGRATION_URL) {
  console.error('DATABASE_TEST_MIGRATION_URL points at the development database.');
  process.exit(1);
}
const port = env.PRDM_FALKORDB_TEST_PORT || '6380';
const run = `r${process.pid}`;

// A git hook runs with GIT_DIR and others set: a test that runs git would act on this repository.
const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));

const result = spawnSync('cargo', ['test', '-p', 'prdm-server', ...targets.flatMap((name) => ['--test', name]), '--', '--ignored'], {
  cwd: ROOT,
  stdio: 'inherit',
  env: {
    ...inherited,
    PRDM_TEST_RUN: run,
    PRDM_TEST_OWNER_URL: owner,
    PRDM_TEST_APP_URL: app,
    PRDM_TEST_FALKOR_URL: `redis://:${encodeURIComponent(password)}@127.0.0.1:${port}`,
    PRDM_TEST_FALKOR_PORT: port,
    PRDM_TEST_FALKOR_PASSWORD: password,
  },
});
if (result.error?.code === 'ENOENT') {
  console.warn('WARNING: cargo not found, the Rust tests with databases are SKIPPED.');
  process.exit(0);
}
if (result.error) console.error(`failed to start cargo: ${result.error.message}`);

try {
  await withTestPostgres(env, testDatabaseName(env), async (client) => {
    const { rows } = await client.query('SELECT datname FROM pg_database WHERE starts_with(datname, $1)', [`rusttest_${run}_`]);
    for (const { datname } of rows) await client.query(`DROP DATABASE "${datname}" WITH (FORCE)`);
  });
  await dropRunGraphs(env, `rusttest_${run}`);
} catch (err) {
  console.error(`what this run created stays in the test services: ${err.message}`);
}
process.exit(result.status ?? 1);

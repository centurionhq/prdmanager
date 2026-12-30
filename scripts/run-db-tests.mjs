#!/usr/bin/env node
/**
 * Runs the suites that need databases, in parallel over whatever `npm run test:services` left running and
 * serially otherwise. Every test runs either way. The graphs the run wrote are deleted when it ends.
 *
 * The `db` run builds the Rust gateway for its parity suites (SDD-176); cargo does nothing when no Rust
 * file changed. A `PRDM_GATEWAY_BIN` already set is used as it is.
 *
 * Usage: node scripts/run-db-tests.mjs [vitest args]          the `db` Vitest project (npm run test:db)
 *        node scripts/run-db-tests.mjs e2e [playwright args]  the Playwright journey (npm run test:e2e)
 */
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { availableDbWorkers, dropRunGraphs, ROOT, testEnv } from './test-workers.mjs';
import { e2eWorkerCount } from './test-workers-lib.mjs';

/** The binary, or `''` without a Rust toolchain. A build that fails stops the run. */
function buildGateway() {
  const build = spawnSync('cargo', ['build', '-j', '4', '-p', 'prdm-server'], { cwd: ROOT, stdio: 'inherit' });
  if (build.error?.code === 'ENOENT') {
    console.warn('WARNING: cargo not found, the Rust gateway parity tests are SKIPPED.');
    return '';
  }
  if (build.status !== 0) process.exit(build.status ?? 1);
  return resolve(ROOT, process.env.CARGO_TARGET_DIR || 'target', 'debug/prdm-server');
}

const [mode, ...rest] = process.argv.slice(2);
const slots = await availableDbWorkers();
const run = `r${process.pid}`;
const env = { ...process.env, PRDM_TEST_RUN: run, ...(slots > 1 ? { PRDM_TEST_DB_SLOTS: String(slots) } : {}) };

let args;
let workers = slots;
if (mode === 'e2e') {
  workers = e2eWorkerCount(slots);
  args = ['playwright', 'test', '-c', 'packages/server/tests/e2e/playwright.config.ts', `--workers=${workers}`, ...rest];
  env.NODE_OPTIONS = '--conditions=@prdm/source';
} else {
  args = ['vitest', 'run', '--project', 'db', ...process.argv.slice(2)];
  env.PRDM_GATEWAY_BIN ||= buildGateway();
}

console.log(
  workers > 1
    ? `tests with databases: ${workers} workers, one Postgres database each.`
    : 'tests with databases: serial (npm run test:services creates the databases to run them in parallel).',
);

const result = spawnSync('npx', args, { cwd: ROOT, stdio: 'inherit', env });
if (result.error) console.error(`failed to start "npx ${args.join(' ')}": ${result.error.message}`);
try {
  await dropRunGraphs(testEnv(), run);
} catch (err) {
  console.error(`the graphs of this run stay in falkordb-test: ${err.message}`);
}
process.exit(result.status ?? 1);

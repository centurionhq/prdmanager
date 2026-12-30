#!/usr/bin/env node
/**
 * Runs the suites that need databases, in parallel over whatever `npm run test:services` left running and
 * serially otherwise. Every test runs either way. The graphs the run wrote are deleted when it ends.
 *
 * Usage: node scripts/run-db-tests.mjs [vitest args]          the `db` Vitest project (npm run test:db)
 *        node scripts/run-db-tests.mjs e2e [playwright args]  the Playwright journey (npm run test:e2e)
 */
import { spawnSync } from 'node:child_process';
import { availableDbWorkers, dropRunGraphs, ROOT, testEnv } from './test-workers.mjs';
import { e2eWorkerCount } from './test-workers-lib.mjs';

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

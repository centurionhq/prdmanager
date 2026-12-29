#!/usr/bin/env node
/**
 * Runs the suites that need databases, in parallel over whatever `npm run test:services` left running and
 * serially otherwise. Every test runs either way.
 *
 * Usage: node scripts/run-db-tests.mjs [vitest args]          the `db` Vitest project (npm run test:db)
 *        node scripts/run-db-tests.mjs related <file...>      only what depends on those files (pre-commit)
 *        node scripts/run-db-tests.mjs e2e [playwright args]  the Playwright journey (npm run test:e2e)
 */
import { spawnSync } from 'node:child_process';
import { availableDbWorkers, ROOT } from './test-workers.mjs';
import { e2eWorkerCount } from './test-workers-lib.mjs';

const [mode, ...rest] = process.argv.slice(2);
const uris = await availableDbWorkers();
const env = uris.length > 0 ? { ...process.env, PRDM_TEST_NEO4J_URIS: uris.join(',') } : { ...process.env };

let args;
let workers = Math.max(1, uris.length);
if (mode === 'e2e') {
  workers = e2eWorkerCount(uris);
  args = ['playwright', 'test', '-c', 'packages/server/tests/e2e/playwright.config.ts', `--workers=${workers}`, ...rest];
  env.NODE_OPTIONS = '--conditions=@prdm/source';
} else if (mode === 'related') {
  args = ['vitest', 'related', '--run', '--project', 'db', ...rest];
} else {
  args = ['vitest', 'run', '--project', 'db', ...process.argv.slice(2)];
}

console.log(
  workers > 1
    ? `tests with databases: ${workers} workers, one Neo4j and one Postgres database each.`
    : 'tests with databases: serial (npm run test:services starts the instances to run them in parallel).',
);

const result = spawnSync('npx', args, { cwd: ROOT, stdio: 'inherit', env });
if (result.error) console.error(`failed to start "npx ${args.join(' ')}": ${result.error.message}`);
process.exit(result.status ?? 1);

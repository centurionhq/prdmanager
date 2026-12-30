/**
 * PRD-008 §4.4 (WO-409): orchestration logic for `scripts/hooks/pre-push`, pulled into its own module so
 * it can be exercised by `packages/server/tests/unit/pre-push-hook.test.ts` without ever running the real
 * (expensive) build/test/e2e stages. Every function here takes its side-effecting dependencies (env,
 * clock, logger, filesystem) as injectable parameters defaulting to the real ones, so the tests can pass
 * fakes instead of monkey-patching globals.
 *
 * `runStages` itself never touches `child_process`: each `Stage.run()` is supplied by the caller
 * (`scripts/hooks/pre-push` wires up the real `npm run <script>` / `npx playwright` commands), so this
 * module stays a pure orchestrator -- order, first-failure cutoff, and duration measurement/formatting --
 * regardless of what a stage actually does.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * @typedef {object} StageOutcome
 * @property {boolean} success
 * @property {number} [exitCode] - Process exit code to propagate when `success` is false (default 1).
 * @property {string} [message] - Extra context to print (e.g. a spawn error, or a Chromium-missing hint).
 */

/**
 * @typedef {object} Stage
 * @property {string} name
 * @property {() => (StageOutcome | Promise<StageOutcome>)} run
 */

/**
 * @typedef {object} RunStagesResult
 * @property {boolean} success
 * @property {string | null} failedStage
 * @property {number} exitCode
 */

/**
 * `PRDM_SKIP_HOOKS=1` bypasses pre-commit/pre-push repo-wide (same variable the `commit-msg` hook and
 * `scripts/hooks/install.mjs`'s generated wrappers already document).
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {boolean}
 */
export function isSkipped(env = process.env) {
  return env.PRDM_SKIP_HOOKS === '1';
}

/**
 * Runs `stages` in order, stopping at the first failure. Prints `"<name>: <duration>s"` for every stage
 * that starts (whether it passes or fails), via the injectable `log`/`logError`, using `now()` (default
 * `Date.now`) to measure wall-clock duration -- swapped out in tests for a fake, deterministic clock.
 *
 * @param {Stage[]} stages
 * @param {{ now?: () => number, log?: (line: string) => void, logError?: (line: string) => void }} [options]
 * @returns {Promise<RunStagesResult>}
 */
export async function runStages(stages, options = {}) {
  const { now = () => Date.now(), log = console.log, logError = console.error } = options;

  for (const stage of stages) {
    const startedAt = now();
    /** @type {StageOutcome} */
    let outcome;
    try {
      outcome = await stage.run();
    } catch (error) {
      outcome = { success: false, message: error instanceof Error ? error.message : String(error) };
    }
    const durationSeconds = ((now() - startedAt) / 1000).toFixed(1);

    if (outcome.success) {
      log(`${stage.name}: ${durationSeconds}s`);
      continue;
    }

    logError(`${stage.name}: ${durationSeconds}s (FAILED)`);
    if (outcome.message) logError(outcome.message);
    return { success: false, failedStage: stage.name, exitCode: outcome.exitCode ?? 1 };
  }

  return { success: true, failedStage: null, exitCode: 0 };
}

/**
 * Detects whether Playwright's Chromium build is installed, without ever shelling out or importing
 * `@playwright/test` -- just a filesystem check for a `chromium-*` directory under Playwright's browser
 * cache (`PLAYWRIGHT_BROWSERS_PATH` if set, else `~/.cache/ms-playwright`, Playwright's own default on
 * Linux/macOS). Returns the matched directory's absolute path, or `null` if Chromium isn't installed
 * there -- the caller is expected to print the exact fix (`npx playwright install chromium`) itself
 * rather than let Playwright fail mid-run with a much less actionable stack trace.
 *
 * @param {{ env?: NodeJS.ProcessEnv, homedir?: () => string, existsSync?: (p: string) => boolean, readdirSync?: (p: string) => string[] }} [options]
 * @returns {string | null}
 */
export function findChromiumInstallDir(options = {}) {
  const { env = process.env, homedir = os.homedir, existsSync = fs.existsSync, readdirSync = fs.readdirSync } = options;

  const override = env.PLAYWRIGHT_BROWSERS_PATH;
  const browsersDir = override ? override : path.join(homedir(), '.cache', 'ms-playwright');
  if (!existsSync(browsersDir)) return null;

  const match = readdirSync(browsersDir).find((entry) => entry.startsWith('chromium-'));
  return match ? path.join(browsersDir, match) : null;
}

// The Rust test targets (`crates/server/tests/<name>.rs`) that cover one part of the server. A part that is not here
// is shared by many: a change to it runs them all.
const RUST_MODULE_TESTS = {
  agent: ['agent'],
  auth: ['auth', 'auth_shared'],
  collab: ['collab_owner', 'collab_process', 'collab_ws'],
  design: ['design_routes', 'design_store'],
  designgen: ['design_jobs'],
  engine: ['engine', 'graph'],
  exports: ['exports'],
  jobs: ['jobs', 'design_jobs'],
  ops: ['ops_migrate', 'collab_owner'],
  preview: ['exports'],
  public_site: ['public_site'],
  quotas: ['quotas'],
};
const RUST_CRATE_TESTS = {
  agent: ['agent', 'design_jobs'],
  'design-html': ['design_routes', 'design_store', 'design_jobs', 'exports'],
  export: ['exports'],
  'yrs-patched': ['collab_owner', 'collab_process', 'collab_ws'],
};
/** What the Rust tests are built from or run against, besides `crates/`. */
const RUST_INPUTS = /^(Cargo\.(toml|lock)$|rust-toolchain\.toml$|\.cargo\/config|packages\/db\/migrations\/|docker\/postgres\/|docker-compose\.yml$)/;

/**
 * The test targets of one changed file: `[]` for none, `null` for all of them.
 *
 * @param {string} file
 * @returns {string[] | null}
 */
function rustTestsOf(file) {
  if (RUST_INPUTS.test(file)) return null;
  if (!file.startsWith('crates/') || /(\.md|\/Dockerfile[^/]*)$|^crates\/server\/(deploy|examples)\//.test(file)) return [];
  const test = /^crates\/server\/tests\/([^/]+)\.rs$/.exec(file);
  if (test) return [test[1]];
  const part = /^crates\/server\/src\/([^/]+?)(\.rs$|\/)/.exec(file);
  if (part) return RUST_MODULE_TESTS[part[1]] ?? null;
  return RUST_CRATE_TESTS[file.split('/')[1]] ?? null;
}

/**
 * @param {string[]} changedFiles
 * @returns {string[] | 'all'}
 */
export function rustTestTargets(changedFiles) {
  const perFile = changedFiles.map(rustTestsOf);
  if (perFile.includes(null)) return 'all';
  return [...new Set(perFile.flat())].sort();
}

/**
 * The gateway parity suites live in `packages/server`: none once it is deleted.
 *
 * @param {string} root
 * @param {{ existsSync?: (p: string) => boolean, readdirSync?: (p: string) => string[] }} [options]
 */
export function hasGatewaySuites(root, options = {}) {
  const { existsSync = fs.existsSync, readdirSync = fs.readdirSync } = options;
  const directory = path.join(root, 'packages', 'server', 'tests', 'integration');
  return existsSync(directory) && readdirSync(directory).some((name) => name.startsWith('gateway'));
}

/**
 * Which stages a push runs, given what it changes: only the tests related to that. The whole e2e journey,
 * and every test, run by hand (`npm test`, `npm run test:e2e`) or with `PRDM_PUSH_FULL=1`.
 *
 * @param {string[] | null} changedFiles - `null` when they cannot be known: then everything runs.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{ full: boolean, unit: boolean, db: boolean, schema: boolean, gateway: boolean, rust: string[] | 'all', testProjects: boolean }}
 */
export function planPush(changedFiles, env = process.env) {
  if (changedFiles === null || env.PRDM_PUSH_FULL === '1') {
    return { full: true, unit: true, db: true, schema: false, gateway: false, rust: 'all', testProjects: true };
  }
  const code = changedFiles.some((file) => /\.(ts|tsx|js|mjs|json)$/.test(file));
  return {
    full: false,
    unit: code,
    db: code,
    // Vitest follows imports only, and nothing imports these: the database package's suites stand for them.
    schema: changedFiles.some((file) => /^(packages\/db\/migrations\/|docker\/postgres\/|docker-compose\.yml$)/.test(file)),
    // The Rust gateway has no module graph Vitest can follow: its parity suites stand for it.
    gateway: changedFiles.some((file) => file.startsWith('crates/server/') && !file.endsWith('.md')),
    rust: rustTestTargets(changedFiles),
    testProjects: changedFiles.some((file) => /\.test\.tsx?$/.test(file) || file.endsWith('vitest.config.ts')),
  };
}

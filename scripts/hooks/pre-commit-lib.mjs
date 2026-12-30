/**
 * PRD-008 §4.3 (WO-408): pure orchestration pieces for `scripts/hooks/pre-commit`, split out the same
 * way WO-409 split `pre-push` from `pre-push-lib.mjs` -- so `packages/server/tests/unit/pre-commit-hook.
 * test.ts` can exercise the staged-file filtering logic directly, without spawning git or running
 * typecheck/vitest for real. `scripts/hooks/pre-commit` itself stays a thin script that wires these pure
 * functions to real `spawnSync` calls.
 */

/** Staged file extensions that can affect typecheck/test outcomes; nothing else can move the hook past
 * its first gate (WO-408 requirement 1). `vitest.config.ts` is already covered by the `.ts` suffix
 * below, but gets its own explicit check so the intent -- a test-config change must always trigger a run
 * -- stays visible in the code instead of resting on a suffix coincidence. */
const RELEVANT_EXTENSIONS = ['.ts', '.tsx', '.js', '.mjs', '.json'];

/** @param {string} path */
export function isRelevantPath(path) {
  if (RELEVANT_EXTENSIONS.some((ext) => path.endsWith(ext))) return true;
  return path === 'vitest.config.ts' || path.endsWith('/vitest.config.ts');
}

/** Whether a staged path calls for the `cargo` checks (SDD-175). @param {string} path */
export function isRustPath(path) {
  return path.endsWith('.rs') || /(^|\/)Cargo\.(toml|lock)$/.test(path);
}

/** @param {string[]} paths */
export function filterRelevantFiles(paths) {
  return paths.filter(isRelevantPath);
}

/**
 * Parses `git diff --cached --name-only --diff-filter=ACM`'s stdout (one path per line) into a clean
 * array. An empty diff prints an empty string (or a lone blank line, depending on git version), both of
 * which must parse to `[]` rather than `['']`.
 *
 * @param {string} rawOutput
 */
export function parseStagedFiles(rawOutput) {
  return rawOutput
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/**
 * Starts every check at once and writes each one's output whole, as it finishes, so two tools never
 * interleave their lines. Waits for all of them: a commit that fails both ways says so in one run.
 *
 * @param {Array<() => Promise<{ code: number, output: string }>>} checks
 * @param {(output: string) => void} write
 * @returns {Promise<number>} 0 if all passed, else the exit code of the first failing one, in list order
 */
export async function runConcurrently(checks, write) {
  const results = await Promise.all(
    checks.map(async (check) => {
      const result = await check();
      write(result.output);
      return result;
    }),
  );
  return results.find((result) => result.code !== 0)?.code ?? 0;
}

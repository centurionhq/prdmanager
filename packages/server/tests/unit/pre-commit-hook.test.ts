import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { git, gitInit, makeTmpDir, removeDir, writeFiles } from '@prdm/testkit';
import { afterEach, describe, expect, test } from 'vitest';
import { filterRelevantFiles, isRelevantPath, isRustPath, parseStagedFiles, runConcurrently } from '../../../../scripts/hooks/pre-commit-lib.mjs';

// WO-408 / PRD-008 §4.3 (SDD-017 §4.3): `scripts/hooks/pre-commit` itself runs a real typecheck + vitest
// run -- far too expensive to exercise end to end here, the same reason `pre-push-hook.test.ts` (WO-409)
// never spawns the real `pre-push` script either. These tests instead cover:
//   1. the pure pieces of `pre-commit-lib.mjs`, against fakes;
//   2. what the hook runs and how, by spawning the *real* script with fake `npm`/`npx` first on the PATH;
//   3. its two cheapest observable behaviors, spawning it the same way against an isolated `git init`
//      fixture (never this repo's own index -- `GIT_DIR`/`GIT_WORK_TREE` env overrides redirect every git
//      call the script makes, regardless of its own hardcoded `cwd`, so this can never interfere with
//      another agent's concurrent commit in this tree).

const PRE_COMMIT_SCRIPT = fileURLToPath(new URL('../../../../scripts/hooks/pre-commit', import.meta.url));
const NODE = process.execPath;

describe('isRelevantPath / filterRelevantFiles', () => {
  test.each(['a.ts', 'a.tsx', 'a.js', 'a.mjs', 'a.json', 'vitest.config.ts', 'packages/core/vitest.config.ts'])(
    'treats %s as relevant',
    (path) => {
      expect(isRelevantPath(path)).toBe(true);
    },
  );

  test.each(['README.md', 'a.css', 'a.png', 'Dockerfile', 'a.mts', 'a.cjs'])('treats %s as not relevant', (path) => {
    expect(isRelevantPath(path)).toBe(false);
  });

  test('filterRelevantFiles keeps only relevant paths, preserving order', () => {
    expect(filterRelevantFiles(['README.md', 'src/a.ts', 'a.png', 'src/b.mjs'])).toEqual(['src/a.ts', 'src/b.mjs']);
  });

  test('filterRelevantFiles returns [] when nothing is relevant', () => {
    expect(filterRelevantFiles(['README.md', 'a.png'])).toEqual([]);
  });
});

test('isRustPath picks sources and Cargo files only', () => {
  expect(['crates/server/src/lib.rs', 'Cargo.toml', 'crates/server/Cargo.toml', 'Cargo.lock'].every(isRustPath)).toBe(true);
  expect(['src/a.ts', 'README.md', 'docs/a.toml'].some(isRustPath)).toBe(false);
});

describe('parseStagedFiles', () => {
  test('splits newline-separated output into a clean array', () => {
    expect(parseStagedFiles('a.ts\nb.ts\n')).toEqual(['a.ts', 'b.ts']);
  });

  test('parses an empty diff (empty string) to []', () => {
    expect(parseStagedFiles('')).toEqual([]);
  });

  test('drops blank lines', () => {
    expect(parseStagedFiles('a.ts\n\nb.ts\n')).toEqual(['a.ts', 'b.ts']);
  });
});

describe('runConcurrently', () => {
  /** A check that finishes only when the test says so. */
  function held() {
    let finish: (result: { code: number; output: string }) => void = () => {};
    const state = { started: false };
    const run = () => {
      state.started = true;
      return new Promise<{ code: number; output: string }>((resolve) => (finish = resolve));
    };
    return { run, state, finish: (code: number, output: string) => finish({ code, output }) };
  }

  test('starts every check before any of them has finished, and passes when all do', async () => {
    const [a, b] = [held(), held()];
    const written: string[] = [];

    const done = runConcurrently([a.run, b.run], (text) => written.push(text));
    expect([a.state.started, b.state.started]).toEqual([true, true]);
    b.finish(0, 'salida de b\n');
    a.finish(0, 'salida de a\n');

    await expect(done).resolves.toBe(0);
    // Each output whole, in the order they finish.
    expect(written).toEqual(['salida de b\n', 'salida de a\n']);
  });

  test.each([
    [1, 0, 1],
    [0, 2, 2],
    [3, 2, 3],
  ])('exit codes %i and %i give %i, after waiting for both', async (first, second, expected) => {
    const [a, b] = [held(), held()];
    const written: string[] = [];
    const done = runConcurrently([a.run, b.run], (text) => written.push(text));
    b.finish(second, 'b');
    a.finish(first, 'a');

    await expect(done).resolves.toBe(expected);
    expect(written).toEqual(['b', 'a']);
  });
});

describe('scripts/hooks/pre-commit (what it runs, with fake npm and npx)', () => {
  let repo: string;

  afterEach(() => {
    if (repo) removeDir(repo);
  });

  /** A repository with one staged source file and a `bin/` whose npm and npx log their arguments. */
  function fixture(scripts: { npm?: string; npx?: string } = {}) {
    repo = makeTmpDir('prdm-pre-commit-run-');
    gitInit(repo);
    const fake = (name: string, body = '') => `#!/bin/sh\necho "${name} $*" >> "${repo}/calls.log"\n${body}\n`;
    writeFiles(repo, { 'src/a.ts': 'export const a = 1;\n', 'bin/npm': fake('npm', scripts.npm), 'bin/npx': fake('npx', scripts.npx) });
    for (const name of ['npm', 'npx']) chmodSync(`${repo}/bin/${name}`, 0o755);
    git(repo, 'add', 'src/a.ts');
  }

  const run = () =>
    spawnSync(NODE, [PRE_COMMIT_SCRIPT], {
      encoding: 'utf8',
      timeout: 25_000,
      env: { ...process.env, PRDM_SKIP_HOOKS: '', GIT_DIR: `${repo}/.git`, GIT_WORK_TREE: repo, PATH: `${repo}/bin:${process.env.PATH}` },
    });

  const calls = () => (existsSync(`${repo}/calls.log`) ? readFileSync(`${repo}/calls.log`, 'utf8').trim().split('\n').sort() : []);

  /** Fails unless the other fake has started: two checks run one after the other never see each other. */
  const meet = (own: string, other: string) =>
    `touch "${repo}/${own}"\ni=0\nwhile [ ! -e "${repo}/${other}" ]; do i=$((i+1)); [ $i -gt 100 ] && exit 9; sleep 0.1; done`;

  test('runs typecheck and the related unit tests at once, and nothing that needs a database', () => {
    fixture();
    // `meet` needs the fixture's own directory, so the fakes are completed once it exists.
    appendFileSync(`${repo}/bin/npm`, meet('npm.started', 'npx.started'));
    appendFileSync(`${repo}/bin/npx`, meet('npx.started', 'npm.started'));

    const result = run();

    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(calls()).toEqual(['npm run typecheck', 'npx vitest related --run --project unit-node --project unit-jsdom src/a.ts']);
  });

  test('a Rust-only commit runs cargo fmt, clippy and test, and no JavaScript check', () => {
    fixture();
    git(repo, 'rm', '--cached', '-q', 'src/a.ts');
    writeFiles(repo, { 'src/lib.rs': '', 'bin/cargo': `#!/bin/sh\necho "cargo $1" >> "${repo}/calls.log"\n` });
    chmodSync(`${repo}/bin/cargo`, 0o755);
    git(repo, 'add', 'src/lib.rs');

    const result = run();

    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(calls()).toEqual(['cargo clippy', 'cargo fmt', 'cargo test']);
  });

  test.each(['npm', 'npx'] as const)('aborts the commit and shows the output when %s fails', (failing) => {
    fixture({ [failing]: 'echo "se rompió en stdout"; echo "se rompió en stderr" >&2; exit 3' });

    const result = run();

    expect(result.status).toBe(3);
    expect(result.stdout).toContain('se rompió en stdout');
    expect(result.stdout).toContain('se rompió en stderr');
  });
});

describe('scripts/hooks/pre-commit (real script, isolated git fixture)', () => {
  let repo: string;

  afterEach(() => {
    if (repo) removeDir(repo);
  });

  /** Spawns the real pre-commit script with git redirected at the isolated fixture repo (`repo`),
   * regardless of the script's own hardcoded ROOT/cwd -- see the top-of-file comment. */
  function runPreCommit(env: NodeJS.ProcessEnv = {}) {
    return execFileSync(NODE, [PRE_COMMIT_SCRIPT], {
      encoding: 'utf8',
      env: { ...process.env, GIT_DIR: `${repo}/.git`, GIT_WORK_TREE: repo, ...env },
      // `pre-commit` exits non-zero when it decides to abort a commit -- that's an assertion target
      // here, not a thrown-away failure, so status is inspected instead of letting execFileSync throw.
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  }

  function runPreCommitExpectingExit(env: NodeJS.ProcessEnv = {}): { status: number; stdout: string; stderr: string } {
    try {
      const stdout = runPreCommit(env);
      return { status: 0, stdout, stderr: '' };
    } catch (err) {
      const e = err as { status: number | null; stdout: string; stderr: string };
      return { status: e.status ?? 1, stdout: e.stdout, stderr: e.stderr };
    }
  }

  test('exits 0 without running typecheck/vitest when no staged file is relevant', () => {
    repo = makeTmpDir('prdm-pre-commit-hook-');
    gitInit(repo);
    writeFiles(repo, { 'README.md': '# fixture\n' });
    git(repo, 'add', 'README.md');

    const start = Date.now();
    const result = runPreCommitExpectingExit();
    const elapsedMs = Date.now() - start;

    expect(result.status).toBe(0);
    // A real "npm run typecheck" on this repo takes well over a second; finishing near-instantly is
    // the observable signal that the hook short-circuited instead of actually invoking it.
    expect(elapsedMs).toBeLessThan(5000);
    expect(result.stdout).not.toContain('typecheck');
  });

  test('respects PRDM_SKIP_HOOKS=1 even when a relevant file is staged', () => {
    repo = makeTmpDir('prdm-pre-commit-hook-');
    gitInit(repo);
    writeFiles(repo, { 'src/a.ts': 'export const a = 1;\n' });
    git(repo, 'add', 'src/a.ts');

    const start = Date.now();
    const result = runPreCommitExpectingExit({ PRDM_SKIP_HOOKS: '1' });
    const elapsedMs = Date.now() - start;

    expect(result.status).toBe(0);
    // Unlike the "nothing relevant staged" case, a.ts staged here WOULD normally trigger a real
    // "npm run typecheck" against this actual repository if the skip were not honored -- finishing
    // near-instantly is the signal that PRDM_SKIP_HOOKS short-circuited before that ever happened.
    expect(elapsedMs).toBeLessThan(5000);
  });
});

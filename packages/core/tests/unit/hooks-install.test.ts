/**
 * WO-410 (PRD-008 §4.5 / SDD-017 §4.5): the pure install logic of `scripts/hooks/install.mjs`, against a
 * disposable fixture directory rather than this repo's own `.git/hooks` — installing a real, executing
 * pre-commit hook into *this* repository's working tree as a side effect of a test would intercept every
 * other commit made against it for the rest of the process's life, including work happening concurrently
 * in the same tree.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
// eslint-disable-next-line -- scripts/hooks/install.mjs lives outside any package's src on purpose (WO-410 doc comment).
import { installOne, nodeVersionWarning, planInstall, wrapperContent } from '../../../../scripts/hooks/install.mjs';

describe('scripts/hooks/install.mjs', () => {
  let hooksDir: string;

  beforeEach(() => {
    hooksDir = mkdtempSync(join(tmpdir(), 'prdm-hooks-install-'));
  });

  afterEach(() => {
    rmSync(hooksDir, { recursive: true, force: true });
  });

  test('wrapperContent delegates to the versioned script by kind', () => {
    expect(wrapperContent('pre-commit')).toContain('scripts/hooks/pre-commit');
    expect(wrapperContent('pre-push')).toContain('scripts/hooks/pre-push');
    expect(wrapperContent('pre-commit')).toMatch(/^#!\/bin\/sh/);
  });

  test('installOne writes a fresh wrapper when the hook file does not exist yet', () => {
    const result = installOne(hooksDir, 'pre-commit');
    expect(result.status).toBe('installed');
    expect(readFileSync(join(hooksDir, 'pre-commit'), 'utf8')).toBe(wrapperContent('pre-commit'));
    expect(statSync(join(hooksDir, 'pre-commit')).mode & 0o777).toBe(0o755);
  });

  test('planInstall installs both hook kinds', () => {
    const results = planInstall(hooksDir);
    expect(results.map((r) => r.kind)).toEqual(['pre-commit', 'pre-push']);
    expect(results.every((r) => r.status === 'installed')).toBe(true);
  });

  test('re-running installOne on an already-installed wrapper is a no-op (idempotent)', () => {
    installOne(hooksDir, 'pre-commit');
    const second = installOne(hooksDir, 'pre-commit');
    expect(second.status).toBe('unchanged');
  });

  test('refuses to overwrite a pre-existing hook that is not the prdm wrapper', () => {
    writeFileSync(join(hooksDir, 'pre-commit'), '#!/bin/sh\necho "some other tool own hook"\n', 'utf8');
    const result = installOne(hooksDir, 'pre-commit');
    expect(result.status).toBe('refused');
    expect(result.message).toContain('already exists');
    // Never overwritten.
    expect(readFileSync(join(hooksDir, 'pre-commit'), 'utf8')).toContain('some other tool own hook');
  });

  test('refuses to write through a symlinked hook path', () => {
    const target = join(hooksDir, 'elsewhere.sh');
    writeFileSync(target, '#!/bin/sh\necho elsewhere\n', 'utf8');
    symlinkSync(target, join(hooksDir, 'pre-push'));
    const result = installOne(hooksDir, 'pre-push');
    expect(result.status).toBe('refused');
    expect(result.message).toContain('symlink');
  });

  test('nodeVersionWarning is null on Node >=24 and non-null below it', () => {
    expect(nodeVersionWarning('24.21.0')).toBeNull();
    expect(nodeVersionWarning('26.0.0')).toBeNull();
    expect(nodeVersionWarning('20.20.2')).toMatch(/Node 20\.20\.2/);
  });
});

/** WO-845: the installer run for real, as `npm run hooks:install` does, inside a disposable repository. */
describe('scripts/hooks/install.mjs run against a temporary repository', () => {
  const SCRIPTS = join(import.meta.dirname, '../../../../scripts');
  // No `GIT_*` from an enclosing hook, and no global/system config of the machine running the tests.
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
  };
  let base: string;
  let repo: string;

  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.com', '-c', 'commit.gpgsign=false', ...args], { cwd, env, encoding: 'utf8' });

  const install = (cwd: string, args: string[] = [], extraEnv: Record<string, string> = {}) =>
    spawnSync(process.execPath, [join(cwd, 'scripts/hooks/install.mjs'), ...args], { cwd, env: { ...env, ...extraEnv }, encoding: 'utf8' });

  const hooksPathIn = (cwd: string, scope: string): string => git(cwd, 'config', scope, '--get', 'core.hooksPath').trim();

  const commitRunsPreCommit = (cwd: string): boolean => {
    git(cwd, 'commit', '-q', '--allow-empty', '-m', 'probe');
    return existsSync(join(cwd, 'pre-commit-ran'));
  };

  function makeRepo(dirName: string): string {
    const root = join(base, dirName);
    mkdirSync(join(root, 'scripts/hooks'), { recursive: true });
    copyFileSync(join(SCRIPTS, 'entry-point.mjs'), join(root, 'scripts/entry-point.mjs'));
    copyFileSync(join(SCRIPTS, 'hooks/install.mjs'), join(root, 'scripts/hooks/install.mjs'));
    writeFileSync(join(root, 'scripts/hooks/pre-commit'), '#!/bin/sh\ntouch pre-commit-ran\n');
    chmodSync(join(root, 'scripts/hooks/pre-commit'), 0o755);
    git(root, 'init', '-q', '-b', 'main');
    git(root, 'add', 'scripts');
    git(root, 'commit', '-q', '-m', 'init');
    return root;
  }

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'prdm-hooks-repo-'));
    repo = makeRepo('repo');
  });

  afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  test('the installed pre-commit actually runs on commit', () => {
    expect(install(repo).status).toBe(0);
    expect(commitRunsPreCommit(repo)).toBe(true);
  });

  test('fails loudly, writing nothing and leaving git config alone, when core.hooksPath points elsewhere', () => {
    git(repo, 'config', 'core.hooksPath', '.husky');

    const result = install(repo);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('core.hooksPath');
    expect(result.stderr).toContain('.husky');
    expect(result.stderr).toContain('git config --local --unset core.hooksPath');
    expect(result.stdout).not.toContain('wrote');
    expect(existsSync(join(repo, '.git/hooks/pre-commit'))).toBe(false);
    expect(existsSync(join(repo, '.husky'))).toBe(false);
    expect(git(repo, 'config', '--get', 'core.hooksPath').trim()).toBe('.husky');
  });

  test('suggests a repo-local override, not editing the global config, when core.hooksPath is global', () => {
    const globalConfig = join(base, 'gitconfig');
    writeFileSync(globalConfig, `[core]\n\thooksPath = ${join(base, 'shared-hooks')}\n`);
    const result = spawnSync(process.execPath, [join(repo, 'scripts/hooks/install.mjs')], {
      cwd: repo,
      env: { ...env, GIT_CONFIG_GLOBAL: globalConfig },
      encoding: 'utf8',
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`git config --local core.hooksPath '${join(repo, '.git/hooks')}'`);
    expect(result.stderr).not.toContain('--unset');
  });

  test('succeeds when core.hooksPath names the conventional hooks directory', () => {
    git(repo, 'config', 'core.hooksPath', join(repo, '.git/hooks'));
    expect(install(repo).status).toBe(0);
    expect(commitRunsPreCommit(repo)).toBe(true);
  });

  test('installs where git looks when run from a linked worktree', () => {
    const worktree = join(base, 'wt');
    git(repo, 'worktree', 'add', '-q', '-b', 'side', worktree);

    expect(install(worktree).status).toBe(0);
    expect(commitRunsPreCommit(worktree)).toBe(true);
  });

  test('is not a silent no-op when the repository path needs URL encoding', () => {
    const spaced = makeRepo('a repo');
    const result = install(spaced);
    expect(result.status).toBe(0);
    expect(existsSync(join(spaced, '.git/hooks/pre-commit'))).toBe(true);
  });

  /** WO-863: `--fix` removes a repo-local core.hooksPath that names a directory nobody has. */
  describe('--fix', () => {
    const SUGGESTION = 'npm run hooks:install -- --fix';

    test.each(['.husky', '/nonexistent-prdm/hooks'])('unsets a local core.hooksPath pointing to the missing %s, then installs', (value) => {
      git(repo, 'config', 'core.hooksPath', value);

      const result = install(repo, ['--fix']);

      expect(result.status).toBe(0);
      expect(result.stdout).toContain(`unset local core.hooksPath ("${value}")`);
      expect(git(repo, 'config', '--list', '--local')).not.toMatch(/core\.hookspath/i);
      expect(commitRunsPreCommit(repo)).toBe(true);
    });

    test('is only suggested, never applied, when run without the flag', () => {
      git(repo, 'config', 'core.hooksPath', '.husky');

      const result = install(repo);

      expect(result.status).toBe(1);
      expect(result.stderr).toContain(SUGGESTION);
      expect(hooksPathIn(repo, '--local')).toBe('.husky');
    });

    test('leaves a hooksPath whose directory exists (real husky)', () => {
      mkdirSync(join(repo, '.husky'));
      git(repo, 'config', 'core.hooksPath', '.husky');

      const result = install(repo, ['--fix']);

      expect(result.status).toBe(1);
      expect(result.stderr).not.toContain(SUGGESTION);
      expect(hooksPathIn(repo, '--local')).toBe('.husky');
      expect(existsSync(join(repo, '.git/hooks/pre-commit'))).toBe(false);
    });

    test('leaves a relative hooksPath that exists in another worktree sharing the config', () => {
      const worktree = join(base, 'wt');
      git(repo, 'worktree', 'add', '-q', '-b', 'side', worktree);
      mkdirSync(join(repo, '.husky/_'), { recursive: true });
      git(repo, 'config', 'core.hooksPath', '.husky/_');

      const result = install(worktree, ['--fix']);

      expect(result.status).toBe(1);
      expect(result.stderr).not.toContain(SUGGESTION);
      expect(hooksPathIn(repo, '--local')).toBe('.husky/_');
    });

    test('never touches a global core.hooksPath', () => {
      const globalConfig = join(base, 'gitconfig');
      const content = `[core]\n\thooksPath = ${join(base, 'missing')}\n`;
      writeFileSync(globalConfig, content);

      const result = install(repo, ['--fix'], { GIT_CONFIG_GLOBAL: globalConfig });

      expect(result.status).toBe(1);
      expect(result.stderr).not.toContain(SUGGESTION);
      expect(readFileSync(globalConfig, 'utf8')).toBe(content);
    });

    test('unsets only the local value when a global one also exists, and still reports the global one', () => {
      const globalConfig = join(base, 'gitconfig');
      const content = `[core]\n\thooksPath = ${join(base, 'shared-hooks')}\n`;
      writeFileSync(globalConfig, content);
      git(repo, 'config', 'core.hooksPath', '.husky');

      const result = install(repo, ['--fix'], { GIT_CONFIG_GLOBAL: globalConfig });

      expect(result.status).toBe(1);
      expect(result.stderr).toContain('global config');
      expect(git(repo, 'config', '--list', '--local')).not.toMatch(/core\.hookspath/i);
      expect(readFileSync(globalConfig, 'utf8')).toBe(content);
    });

    test('never touches a worktree-scope core.hooksPath', () => {
      git(repo, 'config', 'extensions.worktreeConfig', 'true');
      git(repo, 'config', '--worktree', 'core.hooksPath', '.husky');

      const result = install(repo, ['--fix']);

      expect(result.status).toBe(1);
      expect(result.stderr).not.toContain(SUGGESTION);
      expect(hooksPathIn(repo, '--worktree')).toBe('.husky');
    });

    test('leaves a value that comes from a file the local config includes', () => {
      const included = join(base, 'included');
      writeFileSync(included, '[core]\n\thooksPath = .husky\n');
      git(repo, 'config', 'include.path', included);

      const result = install(repo, ['--fix']);

      expect(result.status).toBe(1);
      expect(result.stderr).not.toContain(SUGGESTION);
      expect(readFileSync(included, 'utf8')).toContain('.husky');
    });
  });
});

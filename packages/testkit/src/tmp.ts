import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export function makeTmpDir(prefix = 'prdm-'): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function writeFiles(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
}

export function removeDir(root: string): void {
  rmSync(root, { recursive: true, force: true });
}

const GIT_IDENTITY = ['-c', 'user.name=prdm-test', '-c', 'user.email=prdm-test@example.com', '-c', 'commit.gpgsign=false'];

/**
 * Variables that make git act on a repository other than the one at `cwd`. Git sets them when it runs a hook
 * (always from a linked worktree), so a test run by a hook would otherwise write into the real repository (WO-859).
 */
export const GIT_LOCATION_VARS = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_IMPLICIT_WORK_TREE',
  'GIT_COMMON_DIR',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_NAMESPACE',
  'GIT_PREFIX',
  'GIT_CONFIG',
  'GIT_SHALLOW_FILE',
  'GIT_GRAFT_FILE',
];

export function withoutGitLocationEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !GIT_LOCATION_VARS.includes(name)));
}

export function git(root: string, ...args: string[]): string {
  // A hook also inherits GIT_AUTHOR_*/GIT_COMMITTER_*, which would override the fixture identity above.
  const env = Object.fromEntries(Object.entries(withoutGitLocationEnv(process.env)).filter(([name]) => !/^GIT_(AUTHOR|COMMITTER)_/.test(name)));
  return execFileSync('git', [...GIT_IDENTITY, ...args], { cwd: root, env, encoding: 'utf8' });
}

export function gitInit(root: string): void {
  git(root, 'init', '-q', '-b', 'main');
}

export function commitAll(root: string, message: string): string {
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', message);
  return git(root, 'rev-parse', 'HEAD').trim();
}

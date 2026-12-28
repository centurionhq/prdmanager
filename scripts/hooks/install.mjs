#!/usr/bin/env node
/**
 * PRD-008 §4.5 (WO-410): `npm run hooks:install`. Writes thin wrappers at `.git/hooks/pre-commit` and
 * `.git/hooks/pre-push` that delegate to the versioned scripts at `scripts/hooks/pre-commit`/`pre-push`
 * (SDD-017 §4.3/4.4). Deliberately does NOT reuse `packages/core/src/scaffold/hooks.ts` (`prdm hooks
 * install`, for `commit-msg`/`post-commit`): that installer *merges* a marker block into whatever else
 * already lives in the hook file, appropriate for a shared governance hook every prdm project gets. This
 * one governs only this repository's own pre-commit/pre-push and refuses outright the moment a foreign
 * hook is already there (SDD-017 §4.5's own criterion), rather than trying to merge with it — a
 * pre-commit/pre-push is far more likely to already carry a project's own conventions (lint-staged,
 * husky, …) than commit-msg/post-commit ever are.
 *
 * Always writes to `<git-common-dir>/hooks` (shared by every linked worktree), and only when that is where
 * git will look (WO-845): if `core.hooksPath` points elsewhere the wrappers would never run, so it writes
 * nothing, exits 1 and prints the command that fixes it. It deliberately neither writes into that other
 * directory (it may be versioned, shared across repositories or owned by husky) nor edits git config
 * on its own -- both are the user's call.
 *
 * `--fix` (WO-863) is that call for one case only: a repo-local `core.hooksPath` naming a directory that
 * exists in no worktree (a leftover of a removed husky) is unset before installing. Global, system,
 * worktree-scope and included values are never edited, nor is a path that exists.
 *
 * The install logic (`planInstall`/`installOne`) takes its directories as plain arguments rather than
 * reading them from `import.meta.dirname`/`process.cwd()` itself, so tests can point it at a disposable
 * fixture directory instead of this repository's own real `.git/hooks` — installing a real, executing
 * pre-commit hook into *this* repo's working tree as a side effect of a test would intercept every other
 * commit made against it for the rest of the process's life, including any other work happening
 * concurrently in the same tree.
 *
 * Usage: node scripts/hooks/install.mjs [--fix]
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, lstatSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { isEntryPoint } from '../entry-point.mjs';

export const HOOK_KINDS = ['pre-commit', 'pre-push'];
export const HOOK_MODE = 0o755;

export function wrapperContent(kind) {
  return [
    '#!/bin/sh',
    `# Managed by "npm run hooks:install" (PRD-008 / SDD-017). Delegates to the versioned script at`,
    `# scripts/hooks/${kind} -- edit that file, not this one. Re-running the installer is a no-op once`,
    '# this file matches exactly what it generates; PRDM_SKIP_HOOKS=1 or --no-verify skip the real hook.',
    `exec "$(git rev-parse --show-toplevel)/scripts/hooks/${kind}" "$@"`,
    '',
  ].join('\n');
}

function isSymlink(path) {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch (err) {
    if (err.code === 'ENOENT') return false;
    throw err;
  }
}

function readIfExists(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

/** Installs (or verifies) one hook wrapper at `hooksDir`. Pure I/O, no `ROOT`/cwd assumptions. */
export function installOne(hooksDir, kind) {
  const path = join(hooksDir, kind);
  const expected = wrapperContent(kind);

  if (isSymlink(path)) {
    return { kind, status: 'refused', message: `refusing to write through symlinked hook file: ${path}` };
  }

  const existing = readIfExists(path);
  if (existing === null) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, expected, 'utf8');
    chmodSync(path, HOOK_MODE);
    return { kind, status: 'installed', path };
  }
  if (existing === expected) {
    return { kind, status: 'unchanged', path };
  }
  return {
    kind,
    status: 'refused',
    message: `${path} already exists and is not this repo's ${kind} wrapper. Not overwriting it -- move it aside (or merge it by hand with scripts/hooks/${kind}) and re-run "npm run hooks:install".`,
  };
}

/** Runs `installOne` for every hook kind against `hooksDir`. */
export function planInstall(hooksDir) {
  return HOOK_KINDS.map((kind) => installOne(hooksDir, kind));
}

export function nodeVersionWarning(nodeVersion = process.versions.node) {
  const major = Number.parseInt(nodeVersion.split('.')[0], 10);
  if (major >= 24) return null;
  return `hooks:install: running under Node ${nodeVersion}, but this repo requires Node >=24 (see .nvmrc). Run "nvm use 24" before committing/pushing.`;
}

function git(root, ...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

function canonical(path) {
  try {
    return realpathSync(path);
  } catch (err) {
    if (err.code === 'ENOENT') return path;
    throw err;
  }
}

function isMissing(path) {
  try {
    statSync(path);
    return false;
  } catch (err) {
    return err.code === 'ENOENT';
  }
}

/** Values of `core.hooksPath` written in the repository's own config file, includes not followed. */
function localHooksPaths(root) {
  try {
    return git(root, 'config', '--local', '--no-includes', '--get-all', 'core.hooksPath').split('\n');
  } catch (err) {
    if (err.status === 1) return [];
    throw err;
  }
}

/**
 * Whether `--fix` may unset `core.hooksPath`: the value in effect is the single one written in the local
 * config, and it names nothing in any worktree. All are checked because they share that config and a
 * relative path resolves in each (husky's gitignored `.husky/_` may exist in only one of them).
 */
function isStaleLocalHooksPath(root) {
  const [scope, value] = git(root, 'config', '--show-scope', '--get', 'core.hooksPath').split('\t');
  const local = localHooksPaths(root);
  if (scope !== 'local' || local.length !== 1 || local[0] !== value) return false;

  const path = git(root, 'config', '--type=path', '--get', 'core.hooksPath');
  return git(root, 'worktree', 'list', '--porcelain')
    .split('\n')
    .filter((field) => field.startsWith('worktree '))
    .every((field) => isMissing(resolve(field.slice('worktree '.length), path)));
}

/** Why the wrappers would never run, with the command that fixes it; `null` when git looks at `hooksDir`. */
function hooksPathProblem(root, hooksDir) {
  const effective = git(root, 'rev-parse', '--path-format=absolute', '--git-path', 'hooks');
  if (canonical(effective) === canonical(hooksDir)) return null;

  const [scope, value] = git(root, 'config', '--show-scope', '--get', 'core.hooksPath').split('\t');
  const fix = scope === 'local' ? 'git config --local --unset core.hooksPath' : `git config --local core.hooksPath '${hooksDir.replaceAll("'", "'\\''")}'`;
  const suggestion = isStaleLocalHooksPath(root) ? ['That directory does not exist, so this does it for you: npm run hooks:install -- --fix'] : [];
  return [
    `hooks:install: NOT installed. core.hooksPath (${scope} config) is "${value}", so git looks for hooks in`,
    `${effective} and would never run the ones in ${hooksDir}.`,
    `Fix it (after checking nothing in that directory is still needed), then re-run "npm run hooks:install":`,
    `  ${fix}`,
    ...suggestion,
  ].join('\n');
}

/** `--fix`: drops a stale local `core.hooksPath`; anything else is left for `hooksPathProblem` to report. */
function unsetStaleHooksPath(root, hooksDir) {
  if (!hooksPathProblem(root, hooksDir) || !isStaleLocalHooksPath(root)) return;
  const value = git(root, 'config', '--local', '--get', 'core.hooksPath');
  git(root, 'config', '--local', '--unset', 'core.hooksPath');
  console.log(`hooks:install: unset local core.hooksPath ("${value}"), which pointed to a directory that does not exist`);
}

function main() {
  const root = resolve(import.meta.dirname, '..', '..');
  const warning = nodeVersionWarning();
  if (warning) console.warn(warning);

  const hooksDir = join(git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir'), 'hooks');
  if (process.argv.includes('--fix')) unsetStaleHooksPath(root, hooksDir);
  const problem = hooksPathProblem(root, hooksDir);
  if (problem) {
    console.error(problem);
    process.exitCode = 1;
    return;
  }

  const results = planInstall(hooksDir);

  for (const r of results) {
    if (r.status === 'installed') console.log(`hooks:install: wrote ${r.path}`);
    else if (r.status === 'unchanged') console.log(`hooks:install: ${r.path} already up to date`);
    else console.error(`hooks:install: ${r.message}`);
  }

  if (results.some((r) => r.status === 'refused')) {
    process.exitCode = 1;
    return;
  }

  console.log('');
  console.log('pre-commit runs: typecheck, then vitest related on staged files (checks test services first if any relate to the db project).');
  console.log('pre-push runs: build, test:unit, test:services:check, test:db, Playwright e2e.');
  console.log('Skip either with PRDM_SKIP_HOOKS=1, or per-command with git commit/push --no-verify.');
  console.log('CI never validates against Neo4j/Postgres -- skipping pre-push means the change ships with no DB validation at all.');
}

// Only run as a CLI, never on import (so tests can import the pure helpers above without side effects).
if (isEntryPoint(import.meta.url)) main();

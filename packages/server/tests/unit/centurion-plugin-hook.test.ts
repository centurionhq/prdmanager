/**
 * WO-842: the `centurion` Claude Code plugin's PreToolUse hook on `complete_work_order`. The hook is spawned
 * for real (stdin JSON in, decision JSON out) against a throwaway git repo, the same way Claude Code runs it.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const PLUGIN = resolve(import.meta.dirname, '../../../../plugins/centurion');
const HOOK = join(PLUGIN, 'scripts/verify-closing-commit.mjs');

// Inherited GIT_* variables (set whenever the suite runs from inside a git hook) would redirect the fixture's
// commits into the real repository.
const CLEAN_ENV: NodeJS.ProcessEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
};

let root: string;
let repo: string;
let plainDir: string;
let withRefs: string;
let withoutRefs: string;
let multiRefs: string;

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: repo, env: CLEAN_ENV, encoding: 'utf8' }).trim();
}

function commit(message: string): string {
  git('commit', '--allow-empty', '-m', message);
  return git('rev-parse', 'HEAD');
}

interface Outcome {
  status: number | null;
  stdout: string;
  reason: string | null;
}

function runHook(stdin: string, env: NodeJS.ProcessEnv = CLEAN_ENV): Outcome {
  const result = spawnSync(process.execPath, [HOOK], { input: stdin, env, encoding: 'utf8' });
  const stdout = result.stdout.trim();
  if (stdout === '') return { status: result.status, stdout, reason: null };
  const output = JSON.parse(stdout).hookSpecificOutput;
  expect(output).toMatchObject({ hookEventName: 'PreToolUse', permissionDecision: 'deny' });
  return { status: result.status, stdout, reason: output.permissionDecisionReason };
}

function complete(toolInput: Record<string, unknown>, cwd: string = repo, env?: NodeJS.ProcessEnv): Outcome {
  return runHook(
    JSON.stringify({ cwd, hook_event_name: 'PreToolUse', tool_name: 'mcp__prdm-remote__complete_work_order', tool_input: toolInput }),
    env,
  );
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'prdm-centurion-hook-'));
  repo = join(root, 'repo');
  plainDir = join(root, 'plain');
  execFileSync('mkdir', [repo, plainDir]);
  git('init', '--quiet');
  withRefs = commit('feat: algo\n\nRefs: WO-842\nCo-Authored-By: Alguien <a@example.invalid>');
  withoutRefs = commit('feat: menciona WO-842 sin trailer');
  multiRefs = commit('feat: varios\n\nRefs: WO-8420, WO-7');
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('centurion plugin: verify-closing-commit hook', () => {
  it('lets the call through silently when the commit exists and references the work order', () => {
    expect(complete({ id: 'WO-842', commit_sha: withRefs })).toEqual({ status: 0, stdout: '', reason: null });
    expect(complete({ id: 'WO-842', commit_sha: withRefs.slice(0, 7) }).reason).toBeNull();
    expect(complete({ id: 'WO-7', commit_sha: multiRefs }).reason).toBeNull();
  });

  it('blocks when commit_sha is missing', () => {
    const outcome = complete({ id: 'WO-842' });
    expect(outcome.status).toBe(0);
    expect(outcome.reason).toMatch(/falta commit_sha/i);
  });

  it.each(['HEAD', 'abc123', '--output=/tmp/x', 'ABCDEF1', `${'a'.repeat(41)}`, 'abcdef1; rm -rf /', 123])(
    'blocks an invalid commit_sha (%s)',
    (sha) => {
      expect(complete({ id: 'WO-842', commit_sha: sha }).reason).toMatch(/commit_sha inválido/);
    },
  );

  it.each([undefined, 'FR-087', 'WO-', 'WO-842 x', 'WO-.*'])('blocks an invalid work order id (%s)', (id) => {
    expect(complete({ id, commit_sha: withRefs }).reason).toMatch(/id de Work Order inválido/);
  });

  it('blocks a sha that resolves to no commit', () => {
    expect(complete({ id: 'WO-842', commit_sha: '0123456789abcdef' }).reason).toMatch(/no existe/);
  });

  it('blocks a hex-looking branch name that is not a commit sha', () => {
    git('branch', 'deadbeef', withRefs);
    expect(complete({ id: 'WO-842', commit_sha: 'deadbeef' }).reason).toMatch(/no existe/);
  });

  it('blocks a commit without the Refs trailer and says which one to add', () => {
    expect(complete({ id: 'WO-842', commit_sha: withoutRefs }).reason).toContain('Refs: WO-842');
  });

  it('does not accept a longer id that merely starts with the work order id', () => {
    expect(complete({ id: 'WO-842', commit_sha: multiRefs }).reason).toContain('Refs: WO-842');
  });

  it('blocks outside a git repository and says why', () => {
    expect(complete({ id: 'WO-842', commit_sha: withRefs }, plainDir).reason).toMatch(/no es un repositorio git/);
  });

  it('blocks when the session directory does not exist', () => {
    expect(complete({ id: 'WO-842', commit_sha: withRefs }, join(root, 'nope')).reason).toMatch(/directorio de la sesión/);
  });

  it('blocks when git is not available and says why', () => {
    const outcome = complete({ id: 'WO-842', commit_sha: withRefs }, repo, { ...CLEAN_ENV, PATH: plainDir });
    expect(outcome.reason).toMatch(/git no está disponible/);
  });

  it('ignores an inherited GIT_DIR: the session cwd decides the repository', () => {
    const env = { ...CLEAN_ENV, GIT_DIR: join(repo, '.git') };
    expect(complete({ id: 'WO-842', commit_sha: withRefs }, plainDir, env).reason).toMatch(/no es un repositorio git/);
  });

  it('blocks input it cannot read', () => {
    expect(runHook('not json').reason).toMatch(/no se pudo leer/i);
    expect(runHook('null').reason).toMatch(/no se pudo leer/i);
  });

  it('does not modify the repository', () => {
    const before = git('for-each-ref') + git('status', '--porcelain');
    complete({ id: 'WO-842', commit_sha: withRefs });
    expect(git('for-each-ref') + git('status', '--porcelain')).toBe(before);
  });
});

describe('centurion plugin: manifest and hook registration', () => {
  const json = (path: string) => JSON.parse(readFileSync(join(PLUGIN, path), 'utf8'));

  it('declares a manifest named centurion', () => {
    expect(json('.claude-plugin/plugin.json')).toMatchObject({ name: 'centurion', version: expect.any(String) });
  });

  it('registers a blocking PreToolUse command hook in exec form', () => {
    const [entry] = json('hooks/hooks.json').hooks.PreToolUse;
    expect(entry.hooks).toEqual([
      expect.objectContaining({
        type: 'command',
        command: 'node',
        args: ['${CLAUDE_PLUGIN_ROOT}/scripts/verify-closing-commit.mjs'],
        onFailure: 'block',
      }),
    ]);
  });

  it('matches complete_work_order from any MCP server and nothing else', () => {
    const matcher = new RegExp(json('hooks/hooks.json').hooks.PreToolUse[0].matcher);
    expect(matcher.test('mcp__prdm-remote__complete_work_order')).toBe(true);
    expect(matcher.test('mcp__plugin_centurion_prdm__complete_work_order')).toBe(true);
    expect(matcher.test('mcp__prdm-remote__claim_work_order')).toBe(false);
    expect(matcher.test('mcp__prdm-remote__complete_work_order_bulk')).toBe(false);
  });
});

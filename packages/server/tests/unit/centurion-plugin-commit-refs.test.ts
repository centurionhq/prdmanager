/**
 * WO-861: the `centurion` plugin's PreToolUse hook on Bash. In a repository linked to prdm it blocks a
 * `git commit` whose message has no `Refs: WO-<n>` line. It reads the command without evaluating it, and
 * when it cannot tell what the message will be it lets the command through and says so.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const PLUGIN = resolve(import.meta.dirname, '../../../../plugins/centurion');
const HOOK = join(PLUGIN, 'scripts/require-refs.mjs');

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
/** Linked to prdm; HEAD has no Refs line. */
let linked: string;
/** Linked to prdm; HEAD has a Refs line. */
let done: string;
/** A repository without `.prdm.yaml`. */
let plain: string;

function repo(name: string, message: string, prdm: boolean): string {
  const dir = join(root, name);
  execFileSync('git', ['init', '--quiet', dir], { env: CLEAN_ENV });
  if (prdm) writeFileSync(join(dir, '.prdm.yaml'), 'project:\n  id: prj_0123456789abcdef\n');
  execFileSync('git', ['commit', '--quiet', '--allow-empty', '-m', message], { cwd: dir, env: CLEAN_ENV });
  return dir;
}

type Verdict = 'silent' | 'deny' | 'unknown';

function hook(command: unknown, cwd: string = linked): { verdict: Verdict; text: string } {
  const input = JSON.stringify({ cwd, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } });
  const result = spawnSync(process.execPath, [HOOK], { input, env: CLEAN_ENV, encoding: 'utf8' });
  expect(result.status).toBe(0);
  if (result.stdout === '') return { verdict: 'silent', text: '' };
  const output = JSON.parse(result.stdout);
  const specific = output.hookSpecificOutput;
  if (specific.permissionDecision !== undefined) {
    expect(specific.permissionDecision).toBe('deny');
    return { verdict: 'deny', text: specific.permissionDecisionReason };
  }
  // Never "allow": that would skip the user's permission prompt.
  expect(output.systemMessage).toBe(specific.additionalContext);
  return { verdict: 'unknown', text: output.systemMessage };
}

const claudeHeredoc = (message: string, quote = "'") => `git commit -m "$(cat <<${quote}EOF${quote}\n${message}\nEOF\n)"`;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'prdm-centurion-refs-'));
  linked = repo('linked', 'sin trailer', true);
  done = repo('done', 'x\n\nRefs: WO-9', true);
  plain = repo('plain', 'sin trailer', false);
  writeFileSync(join(linked, 'good.txt'), 'feat: x\n\nRefs: WO-3\n');
  writeFileSync(join(linked, 'bad.txt'), 'feat: x\n');
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('centurion plugin: commit without Refs in a linked repository', () => {
  it.each([
    'git commit -m "feat: x"',
    "git commit -am 'feat: x'",
    'git commit -mfeat',
    'git commit --message=feat',
    'git commit --all --message "feat: x"',
    'git add -A && git commit -m "feat: x" 2>&1 | tail -3',
    'git status; git commit -q -m x -- src/a.ts',
    'GIT_EDITOR=true git -c user.name=x commit -m x',
    'command git commit -m x',
    'if true; then git commit -m x; fi',
    'git commit -m "feat: cierra WO-12"',
    'git commit -m "feat: x" -m "Refs: FR-12"',
    'git commit -m x # Refs: WO-1',
    'git commit -m x && echo "Refs: WO-1"',
    'git commit -F bad.txt',
    'git commit --file=bad.txt',
    'git commit -F - <<EOF\nfeat: x\nEOF',
    'git commit -F- <<< "feat: x"',
    'git commit --amend -m "feat: x"',
    'git commit --amend --no-edit',
    'git commit -m "feat: x" --trailer "Co-Authored-By: a <a@b.c>"',
    claudeHeredoc("feat: x\n\nun texto con 'comillas', \"dobles\" y (paréntesis"),
    claudeHeredoc('feat: cuesta $5', '"'),
  ])('blocks %j', (command) => {
    const { verdict, text } = hook(command);
    expect(verdict).toBe('deny');
    expect(text).toContain('Refs: WO-<número>');
  });

  it('follows cd, subshells and -C to the repository being committed to', () => {
    expect(hook(`cd ${linked} && git commit -m x`, plain).verdict).toBe('deny');
    expect(hook(`git -C ${linked} commit -m x`, plain).verdict).toBe('deny');
    expect(hook(`(cd ${plain} && git commit -m x)`).verdict).toBe('silent');
    expect(hook(`(cd ${plain}) && git commit -m x`).verdict).toBe('deny');
    expect(hook(`cd ${plain} && git commit -m x`).verdict).toBe('silent');
  });
});

describe('centurion plugin: commands it lets through silently', () => {
  it.each([
    'git commit -m "feat: x" -m "Refs: WO-12"',
    'git commit -m "feat: x\n\nRefs: WO-12\nCo-Authored-By: a <a@b.c>"',
    "git commit -am $'feat: x\\n\\nRefs: WO-12'",
    'git commit -m x --trailer "Refs: WO-12"',
    'git commit -m x --trailer=Refs=WO-12',
    'git commit -F good.txt',
    'git commit -F - <<EOF\nfeat: x\n\nRefs: WO-1, WO-2\nEOF',
    claudeHeredoc("feat: x\n\nit's (done)\n\nRefs: WO-12"),
    'git commit -m "feat: $(date)\n\nRefs: WO-12"',
    'git commit --dry-run -m x',
    'git commit-tree -m x abc',
    'git log --grep commit -m',
    'echo "git commit -m x"',
    "cat > s.sh <<'EOF'\ngit commit -m x\nEOF",
    'ls # git commit -m x',
    'npm test',
  ])('%j', (command) => {
    expect(hook(command).verdict).toBe('silent');
  });

  it('keeps the message of an amended commit that already has the line', () => {
    expect(hook('git commit --amend --no-edit', done).verdict).toBe('silent');
  });

  it('ignores a repository that is not linked to prdm', () => {
    for (const command of ['git commit -m x', 'git commit', 'git commit -m "$MSG"']) expect(hook(command, plain).verdict).toBe('silent');
  });

  it('ignores input without a command', () => {
    expect(hook(undefined).verdict).toBe('silent');
    expect(spawnSync(process.execPath, [HOOK], { input: 'no json', encoding: 'utf8' })).toMatchObject({ status: 0, stdout: '' });
  });
});

describe('centurion plugin: a message it cannot determine is not blocked, and says so', () => {
  it.each([
    'git commit -m "$MSG"',
    'git commit -m "$(cat msg.txt)"',
    'git commit -m `cat msg.txt`',
    'git commit',
    'git commit --amend',
    'git commit -C HEAD',
    'git commit --fixup HEAD',
    'git commit -F no-existe.txt',
    'printf "Refs: WO-1" > bad.txt && git commit -F bad.txt',
    'echo x | git commit -F -',
    claudeHeredoc('feat: $TITULO', ''),
    'git commit -m "sin cerrar',
    'cd "$DIR" && git commit -m x',
  ])('%j', (command) => {
    const { verdict, text } = hook(command);
    expect(verdict).toBe('unknown');
    expect(text).toContain('Refs: WO-<número>');
  });

  it('never runs any part of the command', () => {
    const marker = join(root, 'ejecutado');
    hook(`git commit -m "$(touch ${marker})" && git commit -F <(touch ${marker})`);
    expect(existsSync(marker)).toBe(false);
  });
});

describe('centurion plugin: commit hook registration', () => {
  it('runs on Bash in exec form, and does not block the command when the hook itself fails', () => {
    const entries = JSON.parse(readFileSync(join(PLUGIN, 'hooks/hooks.json'), 'utf8')).hooks.PreToolUse;
    expect(entries[1]).toEqual({
      matcher: '^Bash$',
      hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/scripts/require-refs.mjs'], timeout: 10 }],
    });
  });
});

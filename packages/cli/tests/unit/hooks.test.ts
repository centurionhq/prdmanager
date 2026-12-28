/**
 * WO-855: `prdm hooks install` on a remote-linked (`version: 2`) repository, and the generated hooks on a
 * machine where the `prdm` CLI cannot run. The hooks are driven by real `git commit`s in a disposable
 * repository, with a stub `npx` standing in for "the CLI is / is not installed".
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { gitInit, makeTmpDir, removeDir, writeFiles } from '@prdm/testkit';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { runCli } from '../../src/program.js';

const REMOTE_PROJECT_FILE = [
  'version: 2',
  'project:',
  '  id: prj_0123456789abcdef',
  '  name: Widgets',
  'remote:',
  '  server: https://prdm.example',
  '  org: acme',
  '  project: widgets',
  '',
].join('\n');

describe('prdm hooks install (WO-855)', () => {
  let root: string;
  let binDir: string;
  let stderr: string[];

  const install = (): Promise<number> => runCli(['node', 'prdm', 'hooks', 'install'], { root, stdout: () => {}, stderr: (l) => stderr.push(l) });

  /** `npx` is what the generated hook falls back to in a repo with no `prdm` script or local binary. */
  function stubNpx(body: string): void {
    writeFileSync(join(binDir, 'npx'), `#!/bin/sh\n${body}\n`);
    chmodSync(join(binDir, 'npx'), 0o755);
  }

  function commit() {
    const env = {
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_') && !key.startsWith('PRDM_'))),
      PATH: `${binDir}${delimiter}${process.env.PATH}`,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
    };
    const args = ['-c', 'user.name=t', '-c', 'user.email=t@t.com', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'feat: probe'];
    return spawnSync('git', args, { cwd: root, env, encoding: 'utf8' });
  }

  beforeEach(() => {
    root = makeTmpDir('prdm-hooks-cli-');
    binDir = makeTmpDir('prdm-hooks-bin-');
    stderr = [];
    gitInit(root);
    writeFiles(root, { '.prdm.yaml': REMOTE_PROJECT_FILE });
  });

  afterEach(() => {
    removeDir(root);
    removeDir(binDir);
  });

  test('installs both hooks on a remote-linked repository', async () => {
    expect(await install()).toBe(0);
    expect(stderr).toEqual([]);
    expect(readFileSync(join(root, '.git/hooks/commit-msg'), 'utf8')).toContain('# >>> prdm prj_0123456789abcdef >>>');
    expect(existsSync(join(root, '.git/hooks/post-commit'))).toBe(true);
  });

  test('reports an invalid version 2 .prdm.yaml instead of installing', async () => {
    writeFiles(root, { '.prdm.yaml': 'version: 2\nproject:\n  id: nope\n' });
    expect(await install()).not.toBe(0);
    expect(stderr.join('\n')).toContain('.prdm.yaml is invalid');
    expect(existsSync(join(root, '.git/hooks/commit-msg'))).toBe(false);
  });

  test('a commit succeeds, with a warning, when the CLI cannot run', async () => {
    await install();
    stubNpx('echo "npx canceled due to missing packages" >&2\nexit 1');

    const result = commit();

    expect(result.status).toBe(0);
    expect(result.stderr).toContain('prdm: CLI not available; commit message not checked');
  });

  test('a commit is still rejected when the CLI runs and rejects it', async () => {
    await install();
    stubNpx('case "$*" in *--help*) exit 0 ;; esac\necho "missing Refs: trailer" >&2\nexit 1');

    const result = commit();

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('missing Refs: trailer');
    expect(result.stderr).not.toContain('CLI not available');
  });
});

/** Fixtures for the plugin marketplace repo (WO-852..854): a throwaway `plugins/` tree and a git client. */
import { commitAll, gitInit } from '@prdm/testkit';
import { execFile } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `prdm-${prefix}-`));
}

export function writeTree(root: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}

export const PLUGIN_JSON_PATH = 'centurion/.claude-plugin/plugin.json';

/** A `plugins/` tree committed to its own repository: only committed content is published. */
export function createPluginsFixture(pluginJson: unknown = { name: 'centurion', userConfig: { server_url: { type: 'string' } } }): string {
  const root = tempDir('plugins');
  writeTree(root, {
    '.claude-plugin/marketplace.json': '{"name":"centurion","plugins":[{"name":"centurion","source":"./centurion"}]}\n',
    [PLUGIN_JSON_PATH]: `${JSON.stringify(pluginJson, null, 2)}\n`,
    'centurion/scripts/run.sh': '#!/bin/sh\necho ok\n',
  });
  chmodSync(join(root, 'centurion/scripts/run.sh'), 0o755);
  gitInit(root);
  commitAll(root, 'fixture');
  return root;
}

/** A git client that sees neither the developer's config nor the `GIT_*` variables a hook exports
 * (this suite runs inside pre-commit, where `GIT_DIR`/`GIT_INDEX_FILE` point at the real repository).
 * Asynchronous on purpose: the server under test lives in this same process. */
export async function git(args: string[], cwd?: string): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    env: { PATH: process.env.PATH, HOME: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' },
  });
  return stdout;
}

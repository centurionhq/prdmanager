/** WO-852: a bare git repository built deterministically from `plugins/`. */
import { commitAll, gitInit, git as gitSync } from '@prdm/testkit';
import { cpSync, existsSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { buildPluginRepo, preparePluginRepo } from '../../src/plugins/build-plugin-repo.js';
import { createPluginsFixture, git, PLUGIN_JSON_PATH, tempDir, writeTree } from '../helpers/plugin-fixture.js';

const created: string[] = [];
const fixture = (pluginJson?: unknown): string => {
  const dir = createPluginsFixture(pluginJson);
  created.push(dir);
  return dir;
};
const outDir = (): string => {
  const dir = tempDir('repo');
  created.push(dir);
  return join(dir, 'centurion.git');
};
const scratch = (prefix: string): string => {
  const dir = tempDir(prefix);
  created.push(dir);
  return dir;
};
const published = async (repoDir: string): Promise<string[]> =>
  (await git(['--git-dir', repoDir, 'ls-tree', '-r', '--name-only', 'main'])).trim().split('\n').sort();
const FIXTURE_FILES = ['.claude-plugin/marketplace.json', PLUGIN_JSON_PATH, 'centurion/scripts/run.sh'].sort();
const show = (repoDir: string, path: string): Promise<string> => git(['--git-dir', repoDir, 'show', `main:${path}`]);

const originalEnv = { ...process.env };
afterEach(() => {
  process.env = { ...originalEnv };
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('buildPluginRepo (WO-852)', () => {
  test('commits the plugins tree at the root of main in a bare repository', async () => {
    const repoDir = outDir();
    const { commit } = buildPluginRepo({ pluginsDir: fixture(), repoDir });

    expect((await git(['--git-dir', repoDir, 'rev-parse', 'HEAD'])).trim()).toBe(commit);
    expect((await git(['--git-dir', repoDir, 'symbolic-ref', 'HEAD'])).trim()).toBe('refs/heads/main');
    expect((await git(['--git-dir', repoDir, 'rev-parse', '--is-bare-repository'])).trim()).toBe('true');
    expect(await show(repoDir, '.claude-plugin/marketplace.json')).toContain('"centurion"');
    const tree = await git(['--git-dir', repoDir, 'ls-tree', '-r', 'main']);
    expect(tree).toMatch(/^100755 blob \w+\tcenturion\/scripts\/run\.sh$/m);
    expect(tree).toMatch(/^100644 blob \w+\t\.claude-plugin\/marketplace\.json$/m);
  });

  test('the same input yields the same commit sha', () => {
    const first = buildPluginRepo({ pluginsDir: fixture(), repoDir: outDir(), publicUrl: 'https://a.example' });
    const second = buildPluginRepo({ pluginsDir: fixture(), repoDir: outDir(), publicUrl: 'https://a.example' });
    expect(second.commit).toBe(first.commit);
  });

  test('a different input yields a different commit sha', () => {
    const pluginsDir = fixture();
    const before = buildPluginRepo({ pluginsDir, repoDir: outDir() });
    writeFileSync(join(pluginsDir, 'centurion/scripts/run.sh'), '#!/bin/sh\necho changed\n');
    commitAll(pluginsDir, 'changed');
    expect(buildPluginRepo({ pluginsDir, repoDir: outDir() }).commit).not.toBe(before.commit);
  });

  test('injects the public URL as the default of userConfig.server_url, without trailing slash or credentials', async () => {
    const repoDir = outDir();
    const pluginsDir = fixture({ name: 'centurion', userConfig: { server_url: { type: 'string', title: 'URL' } } });
    buildPluginRepo({ pluginsDir, repoDir, publicUrl: 'https://user:hunter2@centurion.example/' });
    const manifest = JSON.parse(await show(repoDir, PLUGIN_JSON_PATH)) as { userConfig: { server_url: unknown } };
    expect(manifest.userConfig.server_url).toEqual({ type: 'string', title: 'URL', default: 'https://centurion.example' });
  });

  test('leaves plugin.json byte for byte when it declares no server_url', async () => {
    const repoDir = outDir();
    buildPluginRepo({ pluginsDir: fixture({ name: 'centurion' }), repoDir, publicUrl: 'https://centurion.example' });
    expect(await show(repoDir, PLUGIN_JSON_PATH)).toBe('{\n  "name": "centurion"\n}\n');
  });

  test('builds when there is no centurion plugin.json at all', () => {
    const pluginsDir = fixture();
    rmSync(join(pluginsDir, PLUGIN_JSON_PATH));
    commitAll(pluginsDir, 'no manifest');
    expect(buildPluginRepo({ pluginsDir, repoDir: outDir(), publicUrl: 'https://a.example' }).commit).toMatch(/^[0-9a-f]{40}$/);
  });

  test('ignores the user git config, its hooks and inherited GIT_* variables', () => {
    const clean = buildPluginRepo({ pluginsDir: fixture(), repoDir: outDir() });
    const pluginsDir = fixture();
    const home = scratch('home');
    writeTree(home, {
      '.gitconfig': `[core]\n\tautocrlf = true\n\thooksPath = ${home}\n[init]\n\ttemplateDir = ${home}/template\n[user]\n\tname = Someone\n`,
      'template/hooks/post-update': '#!/bin/sh\n',
    });
    process.env.HOME = home;
    process.env.GIT_DIR = join(home, 'elsewhere.git');
    process.env.GIT_WORK_TREE = home;
    process.env.GIT_OBJECT_DIRECTORY = join(home, 'objects');
    process.env.GIT_INDEX_FILE = join(home, 'elsewhere.index');
    process.env.GIT_AUTHOR_NAME = 'Someone';

    const repoDir = outDir();
    expect(buildPluginRepo({ pluginsDir, repoDir }).commit).toBe(clean.commit);
    expect(existsSync(join(home, 'elsewhere.git'))).toBe(false);
    expect(existsSync(join(repoDir, 'hooks')) ? readdirSync(join(repoDir, 'hooks')) : []).toEqual([]);
  });

  test('refuses symlinks, which could publish a file from outside plugins/', () => {
    const pluginsDir = fixture();
    symlinkSync('/etc/hostname', join(pluginsDir, 'centurion/leak'));
    commitAll(pluginsDir, 'symlink');
    expect(() => buildPluginRepo({ pluginsDir, repoDir: outDir() })).toThrow(/symlink|not a regular file/);
  });

  test('never publishes env files or editor droppings', async () => {
    const pluginsDir = fixture();
    writeTree(pluginsDir, { 'centurion/.env': 'TOKEN=x', 'centurion/.env.local': 'TOKEN=x', 'centurion/.run.sh.swp': 'x', 'centurion/a~': 'x', '.DS_Store': 'x' });
    gitSync(pluginsDir, 'add', '-A', '-f');
    gitSync(pluginsDir, 'commit', '-q', '-m', 'droppings');
    const repoDir = outDir();
    buildPluginRepo({ pluginsDir, repoDir });
    const files = (await git(['--git-dir', repoDir, 'ls-tree', '-r', '--name-only', 'main'])).trim().split('\n').sort();
    expect(files).toEqual(FIXTURE_FILES);
  });

  test('publishes only committed content: no untracked files, unstaged edits or staged changes', async () => {
    const pluginsDir = fixture();
    const clean = buildPluginRepo({ pluginsDir, repoDir: outDir() });
    writeTree(pluginsDir, { 'centurion/notes.txt': 'private', 'centurion/staged.mjs': 'staged' });
    gitSync(pluginsDir, 'add', 'centurion/staged.mjs');
    writeFileSync(join(pluginsDir, 'centurion/scripts/run.sh'), '#!/bin/sh\necho uncommitted\n');

    const repoDir = outDir();
    expect(buildPluginRepo({ pluginsDir, repoDir }).commit).toBe(clean.commit);
    expect(await published(repoDir)).toEqual(FIXTURE_FILES);
    expect(await show(repoDir, 'centurion/scripts/run.sh')).toBe('#!/bin/sh\necho ok\n');
  });

  test('a plugins/ inside a larger repository publishes only its own committed subtree', async () => {
    const root = scratch('checkout');
    writeTree(root, { 'secret.txt': 'x', 'plugins/.claude-plugin/marketplace.json': '{}\n' });
    gitInit(root);
    commitAll(root, 'initial');
    const repoDir = outDir();
    buildPluginRepo({ pluginsDir: join(root, 'plugins'), repoDir });
    expect(await published(repoDir)).toEqual(['.claude-plugin/marketplace.json']);
  });

  test.each([
    ['is not in a git checkout', () => undefined],
    ['is in a repository without commits', (root: string) => gitInit(root)],
    [
      'was never committed to the enclosing repository',
      (root: string) => {
        gitInit(root);
        gitSync(root, 'commit', '-q', '--allow-empty', '-m', 'empty');
      },
    ],
  ])('disables the marketplace when plugins/ %s', (_case, setUp) => {
    const root = scratch('uncommitted');
    writeTree(root, { 'plugins/.claude-plugin/marketplace.json': '{}\n' });
    setUp(root);
    const errors: Error[] = [];
    expect(preparePluginRepo({ pluginsDir: join(root, 'plugins') }, (error) => errors.push(error as Error))).toBeUndefined();
    expect(errors.map((error) => error.message)).toEqual([expect.stringMatching(/committed content of .*plugins.*git/s)]);
  });

  test('throws when the plugins directory does not exist', () => {
    expect(() => buildPluginRepo({ pluginsDir: join(tempDir('none'), 'plugins'), repoDir: outDir() })).toThrow();
  });
});

describe('the plugin this repository publishes (WO-1213)', () => {
  test('its skills tell the builder to read the approved design and compare', async () => {
    // The working tree, committed apart: the server publishes what is committed.
    const pluginsDir = scratch('plugins-real');
    cpSync(resolve(import.meta.dirname, '../../../../plugins'), pluginsDir, { recursive: true });
    gitInit(pluginsDir);
    commitAll(pluginsDir, 'plugins');
    const repoDir = outDir();

    buildPluginRepo({ pluginsDir, repoDir });

    for (const skillName of ['implement-wo', 'close-wo']) expect(await show(repoDir, `centurion/skills/${skillName}/SKILL.md`)).toContain('read_design_file(design_id, path, revision)');
  });
});


/** WO-854: the plugin repository is built at startup and its routes are wired into `buildServer`. */
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createPool } from '@prdm/db';
import { afterAll, describe, expect, test, vi } from 'vitest';
import { buildServer } from '../../src/build-server.js';
import type { Mailer } from '../../src/mailer.js';
import { preparePluginRepo } from '../../src/plugins/build-plugin-repo.js';
import { createPluginsFixture, git, tempDir } from '../helpers/plugin-fixture.js';
import { buildTestServerEnv } from '../helpers/test-env.js';

const env = buildTestServerEnv();
const created: string[] = [];
const INFO_REFS = '/plugins/centurion.git/info/refs?service=git-upload-pack';

afterAll(() => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true });
});

function fixture(): string {
  const dir = createPluginsFixture();
  created.push(dir);
  return dir;
}

describe('plugin repository at startup (WO-854)', () => {
  test('preparePluginRepo builds into a throwaway directory that dispose removes', async () => {
    const repo = preparePluginRepo({ pluginsDir: fixture(), publicUrl: env.publicUrl }, () => {});
    expect((await git(['--git-dir', repo!.repoDir, 'rev-parse', 'main'])).trim()).toMatch(/^[0-9a-f]{40}$/);
    repo!.dispose();
    expect(existsSync(repo!.repoDir)).toBe(false);
  });

  test('a missing plugins/ or a broken build is reported, never fatal', () => {
    const onError = vi.fn();
    expect(preparePluginRepo({ pluginsDir: join(tempDir('none'), 'plugins') }, onError)).toBeUndefined();
    expect(onError).toHaveBeenCalledOnce();
  });

  test('buildServer serves the repository publicly, outside CSRF, with security headers', async () => {
    const repo = preparePluginRepo({ pluginsDir: fixture() }, () => {})!;
    // Neither the pool nor the mailer opens a socket unless a route that needs them is called.
    const app = buildServer({
      env,
      logger: false,
      pool: createPool({ connectionString: 'postgres://nobody:nothing@127.0.0.1:1/none' }),
      mailer: {} as Mailer,
      pluginRepoDir: repo.repoDir,
    });
    const discovery = await app.inject({ method: 'GET', url: INFO_REFS });
    expect(discovery.statusCode).toBe(200);
    expect(discovery.headers['x-content-type-options']).toBe('nosniff');
    const push = await app.inject({
      method: 'POST',
      url: '/plugins/centurion.git/git-upload-pack',
      headers: { 'content-type': 'application/x-git-upload-pack-request', origin: 'https://evil.example', 'sec-fetch-site': 'cross-site', 'git-protocol': 'version=2' },
      payload: '0014command=ls-refs\n00010000',
    });
    expect(push.statusCode).toBe(200);
    expect(app.routeAccessRegistry.routes.filter((route) => route.path.startsWith('/plugins/'))).toHaveLength(3);
    await app.close();
    repo.dispose();
  });

  test('without a repository there are no plugin routes', async () => {
    const app = buildServer({ env, logger: false, pool: createPool({ connectionString: 'postgres://nobody:nothing@127.0.0.1:1/none' }), mailer: {} as Mailer });
    expect((await app.inject({ method: 'GET', url: INFO_REFS })).statusCode).toBe(404);
    await app.close();
  });
});

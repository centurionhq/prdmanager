/**
 * WO-858 (SDD-134/FR-088): installing the plugin end to end with the real `claude` CLI, against a throwaway
 * server and a throwaway HOME and CLAUDE_CONFIG_DIR. The commands run are the ones the "Construir" screen
 * shows, so the screen cannot drift from what works.
 *
 * Skipped where the `claude` CLI is not installed.
 */
import { commitAll, createMemberFixture, createOrganizationFixture, createProjectFixture, gitInit, makeTmpDir, openTestPg, removeDir, testConfig, truncateAll, type PgTestDb } from '@prdm/testkit';
import { execFile, execFileSync } from 'node:child_process';
import { appendFileSync, cpSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FalkorGraphDatabase, type GraphDatabase } from '@prdm/core';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { developerSetupSteps, PLUGIN_UPDATE_COMMAND, type SetupStepId } from '../../../app/src/routes/construir/developer-setup.js';
import { buildServer } from '../../src/build-server.js';
import { FakeMailer } from '../../src/mailer.js';
import { buildPluginRepo } from '../../src/plugins/build-plugin-repo.js';
import { mutationHeaders } from '../helpers/csrf.js';
import { seedUser } from '../helpers/seed-auth.js';
import { buildTestServerEnv } from '../helpers/test-env.js';

const PASSWORD = 'correct-horse-battery-staple';
const PLUGINS_DIR = fileURLToPath(new URL('../../../../plugins', import.meta.url));

function claudeIsInstalled(): boolean {
  try {
    execFileSync('claude', ['--version'], { stdio: 'ignore', timeout: 30_000 });
    return true;
  } catch {
    return false;
  }
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function filesContaining(dir: string, needle: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => readFileSync(file).includes(needle));
}

describe.skipIf(!claudeIsInstalled())('plugin installation with the claude CLI (WO-858)', () => {
  let pg: PgTestDb;
  let graphDb: GraphDatabase;
  let app: ReturnType<typeof buildServer>;
  let tmp: string;
  let token: string;
  let publicUrl: string;
  let steps: ReturnType<typeof developerSetupSteps>;
  const mcpStatuses: number[] = [];
  const dirs = { plugins: '', repo: '', home: '', config: '', project: '' };

  /** Runs a command as that person would: in the repository, with nothing inherited from this process. */
  function run(command: string, input = ''): Promise<string> {
    const env = {
      PATH: [dirname(process.execPath), process.env.PATH].join(delimiter),
      HOME: dirs.home,
      CLAUDE_CONFIG_DIR: dirs.config,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      DISABLE_AUTOUPDATER: '1',
    };
    return new Promise((resolve, reject) => {
      // Asynchronous on purpose: the server these commands talk to lives in this same process.
      const child = execFile('bash', ['-c', command], { cwd: dirs.project, env, timeout: 120_000 }, (error, stdout, stderr) => {
        if (error) reject(new Error(`${command.split(' ').slice(0, 4).join(' ')}… failed: ${stdout}${stderr}`, { cause: error }));
        else resolve(stdout);
      });
      child.stdin?.end(input);
    });
  }

  const block = (id: SetupStepId, index = 0): string => steps.find((step) => step.id === id)!.blocks[index]!.text;

  function installedVersion(): string[] {
    return readdirSync(join(dirs.config, 'plugins/cache/centurion/centurion')).sort();
  }

  beforeAll(async () => {
    pg = await openTestPg();
    tmp = realpathSync(makeTmpDir());
    for (const name of Object.keys(dirs) as (keyof typeof dirs)[]) dirs[name] = join(tmp, name);
    for (const dir of [dirs.home, dirs.config, dirs.project]) mkdirSync(dir);
    const config = testConfig(tmp);
    graphDb = FalkorGraphDatabase.connect(config.falkor);
    await graphDb.verify();
    await graphDb.migrate();

    const port = await freePort();
    publicUrl = `http://127.0.0.1:${port}`;
    const env = buildTestServerEnv({ falkor: config.falkor, publicUrl, trustedOrigins: [publicUrl] });

    // A copy of this repository's plugins/, so that a later "release" can be committed to it.
    cpSync(PLUGINS_DIR, dirs.plugins, { recursive: true });
    gitInit(dirs.plugins);
    commitAll(dirs.plugins, 'release 1');
    dirs.repo = join(tmp, 'centurion.git');
    buildPluginRepo({ pluginsDir: dirs.plugins, repoDir: dirs.repo, publicUrl });

    app = buildServer({ env, pool: pg.appPool, mailer: new FakeMailer(), logger: false, graphDb, pluginRepoDir: dirs.repo });
    app.addHook('onResponse', async (req, reply) => {
      if (req.url.startsWith('/mcp/')) mcpStatuses.push(reply.statusCode);
    });
    await app.ready();
    await app.listen({ port, host: '127.0.0.1' });

    const owner = await seedUser(env, pg.appPool, PASSWORD);
    const org = await createOrganizationFixture(pg);
    await createMemberFixture(pg, { organizationId: org.id, userId: owner.id, role: 'owner' });
    const project = await createProjectFixture(pg, { orgId: org.id });
    await graphDb.forProject({ id: project.graphProjectId, name: project.name, root: `saas://project/${project.id}` }).clear();

    const host = { host: new URL(publicUrl).host };
    const signIn = await app.inject({ method: 'POST', url: '/api/auth/sign-in/email', payload: { email: owner.email, password: PASSWORD }, headers: host });
    const cookie = [signIn.headers['set-cookie']].flat()[0]!.split(';')[0]!;
    const created = await app.inject({
      method: 'POST',
      url: '/api/app/tokens',
      headers: await mutationHeaders(app, host, publicUrl, cookie),
      payload: { orgSlug: org.slug, name: 'plugin e2e', scopes: ['mcp:read', 'mcp:write'], expiresAt: new Date(Date.now() + 86_400_000).toISOString() },
    });
    token = created.json().secret as string;

    steps = developerSetupSteps({ orgSlug: org.slug, projectSlug: project.slug, projectId: project.graphProjectId, projectName: project.name, origin: publicUrl });
    gitInit(dirs.project);
    writeFileSync(join(dirs.project, '.prdm.yaml'), `${block('repositorio')}\n`);
    // The person's answer to the folder trust dialog, without which `mcp list` starts no server.
    writeFileSync(join(dirs.config, '.claude.json'), JSON.stringify({ projects: { [dirs.project]: { hasTrustDialogAccepted: true } } }));
  }, 180_000);

  afterAll(async () => {
    await app?.close();
    await graphDb?.close();
    await truncateAll(pg.ownerPool);
    await pg.close();
    rmSync(dirs.home, { recursive: true, force: true });
    removeDir(tmp);
  });

  test('the commands on the screen install the plugin and its MCP connects with the personal token', async () => {
    await run(block('instalar'));
    await run(block('token', 1), `${token}\n`);

    expect(await run('claude mcp list')).toMatch(/plugin:centurion:centurion: .*Connected/);
    // "Connected" alone is not proof: the plugin also answers, inert, when it has nothing to talk to.
    expect(mcpStatuses).toContain(200);
    expect(mcpStatuses).not.toContain(401);
    const used = await pg.ownerPool.query(`SELECT 1 FROM "api_tokens" WHERE kind = 'personal' AND last_used_at IS NOT NULL`);
    expect(used.rowCount).toBe(1);
    expect(filesContaining(tmp, token)).toEqual([join(dirs.config, '.credentials.json')]);
  }, 180_000);

  test('the update command on the screen brings a new release to an existing installation, keeping the token', async () => {
    const before = installedVersion();
    appendFileSync(join(dirs.plugins, 'centurion/scripts/require-refs.mjs'), '// release 2\n');
    commitAll(dirs.plugins, 'release 2');
    // What a restart of the server does: a new parentless commit, unrelated to the one already cloned.
    rmSync(dirs.repo, { recursive: true, force: true });
    const { commit } = buildPluginRepo({ pluginsDir: dirs.plugins, repoDir: dirs.repo, publicUrl });

    await run(PLUGIN_UPDATE_COMMAND);

    const added = installedVersion().filter((version) => !before.includes(version));
    expect(added).toHaveLength(1);
    expect(commit.startsWith(added[0]!)).toBe(true);
    mcpStatuses.length = 0;
    expect(await run('claude mcp list')).toMatch(/plugin:centurion:centurion: .*Connected/);
    expect(mcpStatuses).toContain(200);
  }, 180_000);
});

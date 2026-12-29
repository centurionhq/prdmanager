/** WO-939: the design system a project designs with: its choice, the API and the agent's read. */
import { createTenantDb } from '@prdm/db';
import { createMemberFixture, createOrganizationFixture, createProjectFixture, openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { readDesignSystemTool } from '../../src/agent/tools/read-design-system.js';
import type { AgentToolContext } from '../../src/agent/tools/context.js';
import { buildServer } from '../../src/build-server.js';
import { createShippedDesignSystems } from '../../src/design/shipped-systems.js';
import type { DesignSystemCatalog, DesignSystemEntry } from '../../src/design/system-catalog.js';
import { FakeMailer } from '../../src/mailer.js';
import { mutationHeaders } from '../helpers/csrf.js';
import { seedUser } from '../helpers/seed-auth.js';
import { buildTestServerEnv } from '../helpers/test-env.js';

const PASSWORD = 'correct-horse-battery-staple';
const apps: ReturnType<typeof buildServer>[] = [];
let pg: PgTestDb;

beforeAll(async () => {
  pg = await openTestPg();
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  await truncateAll(pg.ownerPool);
});

afterAll(async () => {
  await pg.close();
});

const entry = (id: string): DesignSystemEntry => ({
  id,
  name: id.toUpperCase(),
  category: 'base',
  theme: 'dark',
  swatches: ['#000000'],
  guide: `# ${id}`,
  components: new Map([['button', '<button></button>']]),
});
const catalog: DesignSystemCatalog = { list: async () => [entry('other'), entry('centurion')] };

async function setup() {
  const env = buildTestServerEnv();
  const app = buildServer({ env, pool: pg.appPool, mailer: new FakeMailer(), logger: false, designSystems: catalog });
  apps.push(app);
  const org = await createOrganizationFixture(pg);
  const project = await createProjectFixture(pg, { orgId: org.id });
  const host = new URL(env.publicUrl).host;

  async function user(role: 'viewer' | 'editor' | 'admin') {
    const seeded = await seedUser(env, pg.appPool, PASSWORD);
    await createMemberFixture(pg, { organizationId: org.id, userId: seeded.id, role: 'member' });
    await pg.ownerPool.query(`INSERT INTO "project_members" (project_id, user_id, org_id, role) VALUES ($1, $2, $3, $4)`, [project.id, seeded.id, org.id, role]);
    const res = await app.inject({ method: 'POST', url: '/api/auth/sign-in/email', payload: { email: seeded.email, password: PASSWORD }, headers: { host } });
    const cookie = res.headers['set-cookie'];
    return (Array.isArray(cookie) ? cookie[0] : cookie)!.split(';')[0]!;
  }

  const admin = await user('admin');
  const url = `/api/app/organizations/${org.slug}/projects/${project.slug}/design-systems`;
  const get = (cookie = admin) => app.inject({ method: 'GET', url, headers: { host, cookie } });
  const put = async (id: string, cookie = admin) => app.inject({ method: 'PUT', url: `${url}/active`, headers: await mutationHeaders(app, { host }, env.publicUrl, cookie), payload: { id } });
  return { org, project, user, get, put };
}

describe('design systems (WO-939)', () => {
  test('lists what the server ships, with the default one active until the project chooses', async () => {
    const { get, put } = await setup();

    expect((await get()).json()).toEqual({
      systems: [
        { id: 'other', name: 'OTHER', category: 'base', theme: 'dark', swatches: ['#000000'], source: 'shipped', status: 'approved', version: 1 },
        { id: 'centurion', name: 'CENTURION', category: 'base', theme: 'dark', swatches: ['#000000'], source: 'shipped', status: 'approved', version: 1 },
      ],
      total: 2,
      categories: ['base'],
      activeId: 'centurion',
    });
    expect((await put('other')).statusCode).toBe(200);
    expect((await get()).json().activeId).toBe('other');
    expect((await put('centurion')).statusCode).toBe(200);
    expect((await get()).json().activeId).toBe('centurion');
  });

  test('whoever edits the project chooses, and only what exists', async () => {
    const { get, put, user } = await setup();
    const viewer = await user('viewer');

    expect((await put('other', await user('editor'))).statusCode).toBe(200);
    expect((await get(viewer)).statusCode).toBe(200);
    expect((await put('other', viewer)).statusCode).toBe(403);
    expect((await put('nope')).statusCode).toBe(404);
  });

  test('another organization does not see the choice', async () => {
    const { project, put } = await setup();
    await put('other');
    const stranger = await createOrganizationFixture(pg);

    expect(await createTenantDb(pg.appPool).forOrg(stranger.id).designSystems.activeId(project.id)).toBeNull();
  });

  test('offers the systems the server ships, Centurion with its colours and components', async () => {
    const [centurion] = await createShippedDesignSystems().list();

    expect(centurion).toMatchObject({ id: 'centurion', name: 'Centurion' });
    expect(centurion!.swatches.length).toBeGreaterThan(0);
    for (const swatch of centurion!.swatches) expect(swatch).toMatch(/^#[0-9a-f]{6}$/i);
    expect(centurion!.components.get('button')).toContain('<');
    expect(centurion!.guide).toContain('--');
  });

  test('the agent reads the active system and one component of it', async () => {
    const { org, project, put } = await setup();
    await put('other');
    const tool = readDesignSystemTool(catalog);
    const ctx = { pool: pg.appPool, orgId: org.id, project } as unknown as AgentToolContext;

    expect(await tool.execute(ctx, {})).toEqual({ id: 'other', name: 'OTHER', guide: '# other', components: ['button'] });
    expect(await tool.execute(ctx, { component: 'button' })).toEqual({ component: 'button', markup: '<button></button>' });
    await expect(tool.execute(ctx, { component: 'x' })).rejects.toMatchObject({ code: 'unknown_component' });
  });
});

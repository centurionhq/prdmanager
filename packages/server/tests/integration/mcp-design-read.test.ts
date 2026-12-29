/** WO-1045 (SDD-154 F5-24): the designs over the real remote MCP, with what the token and its person may see. */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Neo4jGraphDatabase } from '@prdm/core';
import { createTenantDb } from '@prdm/db';
import { createMemberFixture, createOrganizationFixture, createProjectFixture, makeTmpDir, openTestPg, removeDir, testConfig, truncateAll, type PgTestDb } from '@prdm/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { buildServer } from '../../src/build-server.js';
import { createDesignStore } from '../../src/design/store.js';
import { FakeMailer } from '../../src/mailer.js';
import { mutationHeaders } from '../helpers/csrf.js';
import { seedUser } from '../helpers/seed-auth.js';
import { buildTestServerEnv } from '../helpers/test-env.js';

const PASSWORD = 'correct-horse-battery-staple';
const SCREEN = '<!doctype html>\n<html><head></head><body><h1 data-cn-id="title">Alta</h1></body></html>\n';

let pg: PgTestDb;
let neo4j: Neo4jGraphDatabase;
let tmpRoot: string;
let env: ReturnType<typeof buildTestServerEnv>;
const closing: (() => Promise<unknown>)[] = [];

beforeAll(async () => {
  pg = await openTestPg();
  tmpRoot = makeTmpDir();
  const config = testConfig(tmpRoot);
  neo4j = Neo4jGraphDatabase.connect(config.neo4j);
  await neo4j.verify();
  await neo4j.migrate();
  env = buildTestServerEnv({ neo4j: config.neo4j });
});
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
  await truncateAll(pg.ownerPool);
});
afterAll(async () => {
  await neo4j.close();
  removeDir(tmpRoot);
  await pg.close();
});

async function start() {
  const app = buildServer({ env, pool: pg.appPool, mailer: new FakeMailer(), logger: false, neo4j });
  await app.listen({ port: 0, host: '127.0.0.1' });
  closing.push(() => app.close());
  const address = app.server.address() as { port: number };
  const host = new URL(env.publicUrl).host;

  /** A person with their own organization, project, design and token. */
  async function tenant(scopes: string[] = ['mcp:read', 'mcp:write'], role: 'owner' | 'member' = 'owner', projectRole?: 'viewer') {
    const user = await seedUser(env, pg.appPool, PASSWORD);
    const org = await createOrganizationFixture(pg);
    await createMemberFixture(pg, { organizationId: org.id, userId: user.id, role });
    const project = await createProjectFixture(pg, { orgId: org.id });
    if (projectRole) await pg.ownerPool.query(`INSERT INTO "project_members" (project_id, user_id, org_id, role) VALUES ($1, $2, $3, $4)`, [project.id, user.id, org.id, projectRole]);
    await neo4j.forProject({ id: project.graphProjectId, name: project.name, root: `saas://project/${project.id}` }).clear();
    const signed = await app.inject({ method: 'POST', url: '/api/auth/sign-in/email', payload: { email: user.email, password: PASSWORD }, headers: { host } });
    const cookie = String([signed.headers['set-cookie']].flat()[0]).split(';')[0]!;
    const token = await app.inject({
      method: 'POST',
      url: '/api/app/tokens',
      headers: await mutationHeaders(app, { host }, env.publicUrl, cookie),
      payload: { orgSlug: org.slug, name: 't', scopes, expiresAt: new Date(Date.now() + 86_400_000).toISOString() },
    });
    const repos = createTenantDb(pg.appPool).forOrg(org.id);
    const design = await repos.designs.create({ projectId: project.id, title: `Alta de ${org.slug}`, kind: 'landing', createdBy: user.id });
    await createDesignStore(pg.appPool, org.id).writeFile(design.id, { path: 'index.html', content: SCREEN, expectedVersion: null }, { createdBy: user.id, origin: 'agent', summary: 'x' });
    await repos.designComments.create({ designId: design.id, path: 'index.html', anchor: { type: 'element', elementId: 'title' }, snapshot: { tag: 'h1', path: 'x', text: 'x' }, body: 'Más grande', createdBy: user.id });
    return { user, org, project, design, secret: token.json().secret as string };
  }

  async function connect(graphProjectId: string, secret: string) {
    const client = new Client({ name: 'c', version: '0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${address.port}/mcp/${graphProjectId}`), { requestInit: { headers: { authorization: `Bearer ${secret}` } } }));
    closing.push(() => client.close());
    return async (name: string, args: Record<string, unknown> = {}) => {
      const result = await client.callTool({ name, arguments: args });
      return { isError: result.isError === true, data: result.structuredContent as any };
    };
  }

  return { tenant, connect };
}

describe('designs over the remote MCP', () => {
  test('lists, reads in pages, says the design system and the comments, to someone who may only view', async () => {
    const { tenant, connect } = await start();
    const mine = await tenant(['mcp:read'], 'member', 'viewer');
    const call = await connect(mine.project.graphProjectId, mine.secret);

    expect((await call('list_designs')).data).toMatchObject({ total: 1, designs: [{ designId: mine.design.id, revision: 1 }] });
    expect((await call('get_design', { design_id: mine.design.id })).data.files).toMatchObject([{ path: 'index.html', version: 1 }]);
    const first = (await call('read_design_file', { design_id: mine.design.id, path: 'index.html', limit: 20 })).data;
    const rest = (await call('read_design_file', { design_id: mine.design.id, path: 'index.html', offset: first.nextOffset })).data;
    expect(first.content + rest.content).toBe((await createTenantDb(pg.appPool).forOrg(mine.org.id).designs.readFile(mine.design.id, 'index.html'))!.content);
    expect((await call('read_design_system')).data.components.length).toBeGreaterThan(0);
    expect((await call('list_design_comments', { design_id: mine.design.id })).data.comments).toMatchObject([{ number: 1, body: 'Más grande', elementId: 'title' }]);
  });

  test('refuses a token without the read scope', async () => {
    const { tenant, connect } = await start();
    const mine = await tenant(['mcp:write']);
    const call = await connect(mine.project.graphProjectId, mine.secret);

    expect(await call('list_designs')).toMatchObject({ isError: true, data: { error: 'missing_scope' } });
  });

  test('never reaches a design of another organization or project', async () => {
    const { tenant, connect } = await start();
    const mine = await tenant();
    const theirs = await tenant();
    const call = await connect(mine.project.graphProjectId, mine.secret);

    const other = await createProjectFixture(pg, { orgId: mine.org.id });
    const elsewhere = await createTenantDb(pg.appPool).forOrg(mine.org.id).designs.create({ projectId: other.id, title: 'Otro', kind: 'landing', createdBy: mine.user.id });
    expect(await call('get_design', { design_id: elsewhere.id })).toMatchObject({ isError: true, data: { error: 'not_found' } });

    for (const [name, args] of [
      ['get_design', {}],
      ['read_design_file', { path: 'index.html' }],
      ['list_design_comments', {}],
    ] as const) {
      expect(await call(name, { design_id: theirs.design.id, ...args }), name).toMatchObject({ isError: true, data: { error: 'not_found' } });
    }
    await expect(connect(theirs.project.graphProjectId, mine.secret)).rejects.toThrow();
  });
});

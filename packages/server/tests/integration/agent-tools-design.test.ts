/** WO-923: the agent's design file tools, run through the dispatcher that the loop uses. */
import { createTenantDb } from '@prdm/db';
import type { Neo4jGraphDatabase } from '@prdm/core';
import { createOrganizationFixture, createProjectFixture, createUserFixture, openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { DESIGN_FILE_TOOLS, DESIGN_READ_MAX_CHARS, DESIGN_WRITE_MAX_CHARS } from '../../src/agent/tools/design-files.js';
import { executeAgentTool, type AgentToolContext } from '../../src/agent/tools/index.js';

let pg: PgTestDb;

beforeAll(async () => {
  pg = await openTestPg();
});

afterEach(async () => {
  await truncateAll(pg.ownerPool);
});

afterAll(async () => {
  await pg.close();
});

async function setup() {
  const org = await createOrganizationFixture(pg);
  const projectRow = await createProjectFixture(pg, { orgId: org.id });
  const user = await createUserFixture(pg);
  const db = createTenantDb(pg.appPool).forOrg(org.id);
  const project = (await db.projects.findById(projectRow.id))!;
  const design = await db.designs.create({ projectId: project.id, title: 'Alta', kind: 'mobile_app', createdBy: user.id });
  const ctx: AgentToolContext = {
    pool: pg.appPool,
    neo4j: undefined as unknown as Neo4jGraphDatabase,
    orgId: org.id,
    project,
    loadDocument: async () => null,
    conversationId: 'unused',
    requestedBy: user.id,
    loadSubject: async () => ({ orgRole: 'owner' }),
    design: { id: design.id, request: 'una pantalla de alta' },
  };
  const call = async (name: string, args: unknown, context: AgentToolContext = ctx) => {
    const result = await executeAgentTool(context, DESIGN_FILE_TOOLS, name, JSON.stringify(args));
    return { ok: result.ok, body: JSON.parse(result.resultJson) as Record<string, any> };
  };
  return { db, design, ctx, call };
}

describe('design file tools (WO-923)', () => {
  test('writes a screen in parts, patches it and leaves a revision with the request for each change', async () => {
    const { db, design, call } = await setup();

    expect(await call('create_design_file', { path: 'index.html', content: '<!doctype html><html><head></head><body><h1>Alta</h1>' })).toMatchObject({ ok: true, body: { version: 1, revision: 1 } });
    await call('append_design_file', { path: 'index.html', content: '</body></html>' });
    expect(await call('patch_design_file', { path: 'index.html', expectedText: '>Alta<', replacement: '>Registro<' })).toMatchObject({ ok: true, body: { version: 3 } });

    const listed = await call('list_design_files', {});
    expect(listed.body).toMatchObject({ kind: 'mobile_app', files: [{ path: 'index.html', version: 3 }] });
    const read = await call('read_design_file', { path: 'index.html' });
    expect(read.body.content).toMatch(/<h1[^>]*>Registro<\/h1>/);
    expect((await db.designs.listRevisions(design.id)).map((revision) => [revision.origin, revision.summary])).toEqual(Array(3).fill(['agent', 'una pantalla de alta']));
    expect(await call('delete_design_file', { path: 'index.html' })).toMatchObject({ ok: true, body: { deleted: 'index.html', revision: 4 } });
  });

  test('reads a long file in pages that fit in one answer each', async () => {
    const { call } = await setup();
    const content = '"ñ\n'.repeat(12_000);
    await call('create_design_file', { path: 'a.txt', content: content.slice(0, 30_000) });
    await call('append_design_file', { path: 'a.txt', content: content.slice(30_000) });

    let read = '';
    for (let offset: number | undefined = 0; offset !== undefined; ) {
      const page = await call('read_design_file', { path: 'a.txt', offset });
      expect(page.ok).toBe(true);
      expect((page.body.content as string).length).toBeLessThanOrEqual(DESIGN_READ_MAX_CHARS);
      read += page.body.content;
      offset = page.body.nextOffset;
    }

    expect(read).toBe(content);
  });

  test('the store’s refusals reach the model, and change nothing', async () => {
    const { db, design, call } = await setup();

    for (const [args, code] of [
      [{ path: '../x.html', content: 'x' }, 'invalid_path'],
      [{ path: 'x.js', content: 'x' }, 'invalid_path'],
      [{ path: 'a.html', content: 'x'.repeat(DESIGN_WRITE_MAX_CHARS + 1) }, 'invalid_arguments'],
    ] as const) {
      expect(await call('create_design_file', args)).toMatchObject({ ok: false, body: { error: { code } } });
    }
    expect(await call('read_design_file', { path: 'no.html' })).toMatchObject({ ok: false, body: { error: { code: 'file_not_found' } } });
    expect(await db.designs.listFiles(design.id)).toEqual([]);
  });

  test('a design named by the model is ignored: only the turn’s own is reachable', async () => {
    const { db, design, ctx, call } = await setup();
    const other = await db.designs.create({ projectId: design.projectId, title: 'Otro', kind: 'deck', createdBy: ctx.requestedBy });

    await call('create_design_file', { path: 'a.txt', content: 'x', designId: other.id });

    expect(await db.designs.listFiles(other.id)).toEqual([]);
    expect(await db.designs.listFiles(design.id)).toHaveLength(1);
  });

  test('without a design, or with one of another project, there is nothing to work on', async () => {
    const mine = await setup();
    const theirs = await setup();
    const noDesign = { ok: false, body: { error: { code: 'no_design' } } };

    expect(await mine.call('list_design_files', {}, { ...mine.ctx, design: undefined })).toMatchObject(noDesign);
    expect(await mine.call('create_design_file', { path: 'a.txt', content: 'x' }, { ...mine.ctx, design: { id: theirs.design.id, request: 'r' } })).toMatchObject(noDesign);
    expect(await theirs.db.designs.listFiles(theirs.design.id)).toEqual([]);
  });

  test('a viewer reads but cannot write', async () => {
    const { ctx, call } = await setup();
    const viewer: AgentToolContext = { ...ctx, loadSubject: async () => ({ orgRole: 'member', projectRole: 'viewer' }) };

    expect((await call('list_design_files', {}, viewer)).ok).toBe(true);
    expect(await call('create_design_file', { path: 'a.txt', content: 'x' }, viewer)).toMatchObject({ ok: false, body: { error: { code: 'forbidden' } } });
  });
});

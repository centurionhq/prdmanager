/** Attached images as resources of a design: embedded as data:, the model knows name and size (WO-1078). */
import type { Neo4jGraphDatabase } from '@prdm/core';
import { createPool } from '@prdm/db';
import { openTestPg, testPgConfig, truncateAll, type PgTestDb } from '@prdm/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { DESIGN_FILE_TOOLS } from '../../src/agent/tools/design-files.js';
import { executeAgentTool, type AgentToolContext } from '../../src/agent/tools/index.js';
import { validateDesign } from '../../src/design/validate.js';
import { createDesignStore } from '../../src/design/store.js';
import { createExportJobRunner } from '../../src/export/export-job.js';
import { createPreviewServer } from '../../src/preview/listener.js';
import { signPreviewToken } from '../../src/preview/token.js';
import { createRenderService } from '../../src/render/service.js';
import { mutationHeaders } from '../helpers/csrf.js';
import { setupDesign } from '../helpers/design.js';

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

const IMAGE = Buffer.from('not-really-pixels');
const DATA_URL = `data:image/png;base64,${IMAGE.toString('base64')}`;
const SCREEN = '<!doctype html><html><head></head><body><img src="assets/logo.png" alt="Logo"><img src="assets/ajena.png"></body></html>';

async function setup() {
  const renderer = createRenderService({ enabled: false });
  const fixture = await setupDesign(pg, { renderer });
  const { tenant, project, editor, store } = fixture;
  const conversation = async () => (await tenant.agent.conversations.create({ projectId: project.id, ownerId: editor.id, origin: 'construir' })).id;
  const mine = await conversation();
  const design = await tenant.designs.create({ projectId: project.id, title: 'Con logo', kind: 'landing', createdBy: editor.id, conversationId: mine });
  await store.writeFile(design.id, { path: 'index.html', content: SCREEN, expectedVersion: null }, { createdBy: editor.id, origin: 'agent', summary: 'x' });
  const attach = async (conversationId: string, assetStem: string, content = IMAGE) =>
    (await tenant.attachments.add(
      { conversationId, uploadedBy: editor.id, name: `${assetStem}.png`, mediaType: 'image/png', content, width: 8, height: 6, extractedText: null, assetStem, assetExtension: 'png' },
      { maxPerConversation: 20, maxBytesPerConversation: 1e7, maxBytesPerOrg: 1e8 },
    )) as { id: string };
  await attach(mine, 'logo');
  // Same path, another conversation: not this design's.
  await attach(await conversation(), 'ajena', Buffer.from('ajena'));
  return { ...fixture, renderer, design, attach, mine };
}

describe('attached images in designs (WO-1078)', () => {
  test('the preview embeds the image of the design’s conversation and no other, and forgets a removed one', async () => {
    const { env, org, project, editor, design, tenant, mine } = await setup();
    const secret = 's'.repeat(32);
    const server = createPreviewServer({ pool: pg.appPool, secret, appOrigin: env.publicUrl });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const token = signPreviewToken({ org: org.slug, project: project.slug, design: design.id, revision: 1, user: editor.id }, secret).token;
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/d/${token}/index.html`;

    const first = await (await fetch(url)).text();
    expect(first).toContain(`src="${DATA_URL}"`);
    expect(first).not.toContain(Buffer.from('ajena').toString('base64'));
    expect(first).not.toContain('assets/ajena.png');

    await tenant.attachments.remove((await tenant.attachments.list(mine))[0]!.id);
    expect(await (await fetch(url)).text()).not.toContain(DATA_URL);
    server.closeAllConnections();
    server.close();
  });

  test('whose images are whose is read on the connection that holds the design', async () => {
    const { org, editor, design } = await setup();
    const soloPool = createPool({ connectionString: testPgConfig().appUrl, maxConnections: 1, connectionTimeoutMs: 2000 });
    try {
      const content = SCREEN.replace('</body>', '<img src="assets/otra.png"></body>');
      const solo = createDesignStore(soloPool, org.id);

      await expect(solo.writeFile(design.id, { path: 'index.html', content, expectedVersion: 1 }, { createdBy: editor.id, origin: 'agent', summary: 'y' })).resolves.toBeDefined();
    } finally {
      await soloPool.end();
    }
  });

  test('the exported HTML carries it', async () => {
    const { renderer, design, projectBase, editor, app, host, env } = await setup();
    const base = `${projectBase}/designs/${design.id}/exports`;
    const asked = await app.inject({ method: 'POST', url: base, headers: await mutationHeaders(app, { host }, env.publicUrl, editor.cookie), payload: { format: 'html' } });
    const runner = createExportJobRunner({ pool: pg.appPool, renderer });
    await runner.tick();
    await runner.idle();

    const file = await app.inject({ method: 'GET', url: `${base}/${asked.json().export.id}/download`, headers: { host, cookie: editor.cookie } });

    expect(file.body).toContain(`src="${DATA_URL}"`);
  });

  test('the model is told the name and size of the images, never their content', async () => {
    const { org, project, editor, design, mine } = await setup();
    const ctx: AgentToolContext = {
      pool: pg.appPool,
      neo4j: undefined as unknown as Neo4jGraphDatabase,
      orgId: org.id,
      project: project as never,
      loadDocument: async () => null,
      conversationId: mine,
      requestedBy: editor.id,
      loadSubject: async () => ({ orgRole: 'owner' }),
      design: { id: design.id, request: 'x' },
    };

    const { resultJson } = await executeAgentTool(ctx, DESIGN_FILE_TOOLS, 'list_design_files', '{}');

    expect(JSON.parse(resultJson).images).toEqual([{ path: 'assets/logo.png', width: 8, height: 6 }]);
    expect(resultJson).not.toContain(IMAGE.toString('base64'));
  });

  test('only the conversation’s owner brings one of its images into a design (security review M1)', async () => {
    const { store, design, user, tenant, project, org, mine } = await setup();
    const other = await user('admin');
    const write = (path: string, content: string, expectedVersion: number | null) => store.writeFile(design.id, { path, content, expectedVersion }, { createdBy: other.id, origin: 'manual', summary: 'x' });

    await expect(write('otra.html', '<!doctype html><img src="assets/logo.png">', null)).rejects.toMatchObject({ code: 'invalid_content' });
    await expect(write('index.html', SCREEN.replace('assets/ajena.png', 'assets/logo-2.png'), 1)).rejects.toMatchObject({ code: 'invalid_content' });
    // Written with an entity it is the same name once parsed.
    await expect(write('otra.html', '<!doctype html><img src="assets&#47;logo.png">', null)).rejects.toMatchObject({ code: 'invalid_content' });
    // What the screen already names stays editable.
    await write('index.html', SCREEN.replace('<body>', '<body><p>hola</p>'), 1);
    expect((await tenant.designs.readFile(design.id, 'index.html'))!.content).toContain('hola');

    const ctx: AgentToolContext = {
      pool: pg.appPool,
      neo4j: undefined as unknown as Neo4jGraphDatabase,
      orgId: org.id,
      project: project as never,
      loadDocument: async () => null,
      conversationId: mine,
      requestedBy: other.id,
      loadSubject: async () => ({ orgRole: 'owner' }),
      design: { id: design.id, request: 'x' },
    };
    expect((await executeAgentTool(ctx, DESIGN_FILE_TOOLS, 'list_design_files', '{}')).resultJson).not.toContain('assets/logo.png"}');
    expect(JSON.parse((await executeAgentTool(ctx, DESIGN_FILE_TOOLS, 'list_design_files', '{}')).resultJson).images).toBeUndefined();
  });

  test('a screen that names an attached image is not a broken reference', () => {
    const issues = validateDesign([{ path: 'index.html', content: SCREEN }]);

    expect(issues.filter((issue) => issue.code === 'broken_reference')).toEqual([]);
  });
});

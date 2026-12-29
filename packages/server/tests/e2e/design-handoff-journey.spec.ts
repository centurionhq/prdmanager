/**
 * SDD-168 from end to end (WO-1215), over a real server: design for a PRD, publish it, edit the design, and
 * read the Work Order with a developer's read-only token, which gets the approved version and sees what
 * changed since. Approving the new version takes a person who publishes.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { PASSWORD, startJourney, stopJourney, type Journey } from './harness.js';

const screen = (title: string) => `<!doctype html>\n<html lang="es"><head><meta charset="utf-8"><title>${title}</title></head><body><main><h1 data-cn-id="title">${title}</h1></main></body></html>\n`;

let journey: Journey;
const closing: (() => Promise<unknown>)[] = [];

test.beforeAll(async () => {
  journey = await startJourney();
});

test.afterAll(async () => {
  for (const close of closing.splice(0)) await close();
  await stopJourney(journey);
});

/** A signed-in browser-like session, with the headers a change needs. */
async function session(request: APIRequestContext, email: string) {
  const headers = { origin: journey.baseUrl };
  expect((await request.post(`${journey.baseUrl}/api/auth/sign-in/email`, { headers, data: { email, password: PASSWORD } })).ok()).toBe(true);
  return {
    post: async (path: string, data: object) => {
      const { token } = (await (await request.get(`${journey.baseUrl}/api/app/csrf-token`, { headers })).json()) as { token: string };
      return request.post(`${journey.baseUrl}${path}`, { headers: { ...headers, 'x-csrf-token': token }, data });
    },
  };
}

async function mcp(secret: string) {
  const client = new Client({ name: 'constructor', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${journey.baseUrl}/mcp/${journey.project.graphProjectId}`), { requestInit: { headers: { authorization: `Bearer ${secret}` } } }));
  closing.push(() => client.close());
  return async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const blocks = (result.content as { text: string }[]).map((block) => block.text);
    return { isError: result.isError === true, blocks };
  };
}

/** The JSON of an answer, or of the fenced block inside it. */
const data = (block: string): any => JSON.parse(block.startsWith('{') ? block : block.split('\n').at(-2)!);

test('a design reaches whoever builds it, in the version that was approved', async ({ request, playwright }) => {
  const { alice, bob, org, project, pg, mcpTokenSecret } = journey;
  const author = await mcp(mcpTokenSecret);
  const owner = await session(request, alice.email);
  const developerRequest = await playwright.request.newContext();
  closing.push(() => developerRequest.dispose());
  await pg.ownerPool.query(`UPDATE project_members SET role = 'developer' WHERE project_id = $1 AND user_id = $2`, [project.id, bob.id]);
  const developerSession = await session(developerRequest, bob.email);
  const token = await developerSession.post('/api/app/tokens', { orgSlug: org.slug, name: 'constructor', scopes: ['mcp:read'], expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
  expect(token.ok()).toBe(true);
  const developer = await mcp(((await token.json()) as { secret: string }).secret);

  async function draft(kind: string, title: string, body: string, fields: object = {}) {
    const made = await author('create_document', { kind, title, body, fields });
    expect(made.isError, made.blocks[0]).toBe(false);
    const { document, latestVersion } = data(made.blocks[0]!);
    return { id: document.docId as string, version_id: latestVersion.id as string, content_hash: latestVersion.contentHash as string };
  }
  async function publish(target: { id: string; version_id: string; content_hash: string }) {
    const published = await author('publish_document', target);
    expect(published.isError, published.blocks[0]).toBe(false);
    return data(published.blocks[0]!);
  }
  const sections = (...titles: string[]) => titles.map((title) => `## ${title}\n\nTexto.`).join('\n\n');

  const note = await draft('ART', 'Notas', 'Notas.');
  await publish(note);
  const business = await draft('BC', 'Alta', sections('Problema', 'Impacto esperado', 'Métrica de éxito', 'Costo estimado'), { justified_by: [note.id] });
  await publish(business);
  const prd = await draft('PRD', 'Alta', sections('Problema', 'Alcance', 'Personas y trabajos', 'Métrica de éxito', 'Features derivadas'), { justified_by: [business.id] });

  const designId = data((await author('create_design', { title: 'Alta', kind: 'web_prototype', document_id: prd.id })).blocks[0]!).designId as string;
  expect((await author('write_design_file', { design_id: designId, path: 'index.html', content: screen('Alta'), expected_version: null })).isError).toBe(false);
  expect((await publish(prd)).designs).toEqual([{ designId, revision: 1, generating: false }]);

  expect((await author('write_design_file', { design_id: designId, path: 'index.html', content: screen('Alta nueva'), expected_version: 1 })).isError).toBe(false);
  const blueprint = await draft('SDD', 'Alta técnica', '## Tareas\n\n- [ ] Pantalla de alta. Pantalla: Alta/index.html', { architects: [prd.id], impacts_paths: ['src/**'] });
  await publish(blueprint);

  const orders = data((await developer('list_work_orders', { blueprint_id: blueprint.id })).blocks[0]!);
  const workOrder = orders.results[0].id as string;
  const context = async () => {
    const answer = await developer('get_work_order_context', { id: workOrder });
    expect(answer.blocks).toHaveLength(2);
    const lines = answer.blocks[1]!.split('\n');
    return JSON.parse(lines.at(-2)!).designs[0];
  };
  expect(await context()).toMatchObject({ designId, documentId: prd.id, approvedRevision: 1, currentRevision: 2, changedSinceApproval: true, screens: [{ path: 'index.html', cited: true }] });

  const approved = data((await developer('read_design_file', { design_id: designId, path: 'index.html', revision: 1 })).blocks[0]!);
  expect(approved.content).toContain('>Alta</h1>');
  expect(data((await developer('read_design_system', { design_id: designId, revision: 1 })).blocks[0]!).tokensCss).toContain('--');
  expect(data((await developer('diff_design', { design_id: designId, from_revision: 1 })).blocks[0]!)).toMatchObject({ added: [], removed: [], modified: ['index.html'] });

  // Reading is all a developer's token does, and approving takes who publishes.
  expect((await developer('write_design_file', { design_id: designId, path: 'index.html', content: screen('x'), expected_version: 2 })).isError).toBe(true);
  const pinsPath = `/api/app/organizations/${org.slug}/projects/${project.slug}/documents/${prd.id}/design-pins`;
  expect((await developerSession.post(pinsPath, {})).status()).toBe(403);
  expect((await owner.post(pinsPath, {})).status()).toBe(200);

  expect(await context()).toMatchObject({ approvedRevision: 2, currentRevision: 2, changedSinceApproval: false });
  expect(data((await developer('diff_design', { design_id: designId, from_revision: 2 })).blocks[0]!)).toMatchObject({ added: [], removed: [], modified: [], tokensChanged: false });
});

/**
 * WO-1032 (SDD-154 F5-11, PRD-046 R15): the catalog is listed and filtered by who sees the project, and
 * «hacer uno igual» makes a design only for who can edit it.
 */
import { createTenantDb } from '@prdm/db';
import { describe, expect, test } from 'vitest';
import type { AddressInfo } from 'node:net';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import { createPreviewServer, TEMPLATE_PREVIEW_PATH_PREFIX } from '../../src/preview/listener.js';
import { signTemplatePreviewToken } from '../../src/preview/template-token.js';
import { mutationHeaders } from '../helpers/csrf.js';
import { useConstruirServer } from '../helpers/construir.js';

describe('catalog API (WO-1032)', () => {
  const server = useConstruirServer();

  async function setup() {
    const ctx = await server.setup(createFakeLlmClient([]));
    const url = (tail = '') => `${ctx.projectUrl()}/catalog${tail}`;
    const post = async (tail: string, body: unknown, cookie = ctx.editor.cookie) =>
      ctx.app.inject({ method: 'POST', url: url(tail), payload: body as object, headers: await mutationHeaders(ctx.app, { host: new URL(server.publicUrl).host }, server.publicUrl, cookie) });
    return { ...ctx, url, post, designs: createTenantDb(server.pg.appPool).forOrg(ctx.org.id).designs };
  }

  test('lists every kind of card and filters by type and status', async () => {
    const { get, url } = await setup();
    const all = (await get(url())).json().entries as { type: string; status: string; id: string }[];
    expect(new Set(all.map((entry) => entry.type))).toEqual(new Set(['skill', 'template', 'prompt']));
    expect(new Set(all.map((entry) => entry.status))).toEqual(new Set(['ready', 'needs_provider', 'needs_code', 'no_content']));
    expect(all[0]!.status).toBe('ready');

    const templates = (await get(url('?type=template&status=ready'))).json().entries as { type: string }[];
    expect(templates.length).toBeGreaterThan(5);
    expect(templates.every((entry) => entry.type === 'template')).toBe(true);
    expect((await get(url('?status=soon'))).statusCode).toBe(400);
  });

  test('the detail says why one is not offered', async () => {
    const { get, url } = await setup();
    const res = await get(url('/skill/image-generation'));
    expect(res.json()).toMatchObject({ entry: { status: 'needs_provider', reason: 'No hay un proveedor de imágenes autorizado.' } });
    expect((await get(url('/skill/nothing'))).statusCode).toBe(404);
  });

  test('an editor makes one like a template: a design with its screen and one revision', async () => {
    const { post, designs, project, editor } = await setup();
    const res = await post('/template/analytics-panel/designs', {});
    expect(res.statusCode).toBe(201);
    const design = await designs.findById(res.json().designId);
    expect(design).toMatchObject({ projectId: project.id, kind: 'dashboard', revision: 1, createdBy: editor.id, title: 'Panel de métricas' });
    expect((await post('/template/nothing/designs', {})).statusCode).toBe(404);
    expect((await post('/template/analytics-panel/designs', { conversationId: '00000000-0000-4000-8000-000000000000' })).statusCode).toBe(404);
  });

  test('a viewer lists but creates nothing', async () => {
    const { get, url, post, user, designs, project } = await setup();
    const viewer = await user({ project: 'viewer' });
    expect((await get(url(), viewer.cookie)).statusCode).toBe(200);
    expect((await post('/template/analytics-panel/designs', {}, viewer.cookie)).statusCode).toBe(403);
    expect(await designs.list({ projectId: project.id })).toEqual([]);
  });

  test('the example is served sandboxed on the preview origin, only with a signed link of who still sees the project', async () => {
    const { org, project, editor, user } = await setup();
    const outsider = await user({});
    const listener = createPreviewServer({ pool: server.pg.appPool, secret: 'preview-secret', appOrigin: 'https://app.example.test' });
    await new Promise<void>((done) => listener.listen(0, '127.0.0.1', done));
    const open = (userId: string, secret = 'preview-secret') => {
      const { token } = signTemplatePreviewToken({ org: org.slug, project: project.slug, template: 'analytics-panel', user: userId }, secret);
      return fetch(`http://127.0.0.1:${(listener.address() as AddressInfo).port}${TEMPLATE_PREVIEW_PATH_PREFIX}${token}`);
    };
    const res = await open(editor.id);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toContain("sandbox allow-scripts");
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect((await open(outsider.id)).status).toBe(404);
    expect((await open(editor.id, 'another')).status).toBe(404);
    await new Promise((done) => listener.close(done));
  });
});

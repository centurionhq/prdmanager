/**
 * WO-1038 (SDD-154 F5-17): only an admin approves, an approval is of the version read, a design kept as a
 * template is a pending copy, and what is another organization's is not read.
 */
import { createTenantDb } from '@prdm/db';
import { createOrganizationFixture, createProjectFixture } from '@prdm/testkit';
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import { mutationHeaders } from '../helpers/csrf.js';
import { useConstruirServer } from '../helpers/construir.js';

describe('approval and saving a design as a template (WO-1038)', () => {
  const server = useConstruirServer();

  async function setup() {
    const ctx = await server.setup(createFakeLlmClient([]));
    const admin = await ctx.user({ project: 'admin' });
    const url = (tail: string) => `${ctx.projectUrl()}${tail}`;
    const post = async (tail: string, body: unknown, cookie = ctx.editor.cookie) =>
      ctx.app.inject({ method: 'POST', url: url(tail), payload: body as object, headers: await mutationHeaders(ctx.app, { host: new URL(server.publicUrl).host }, server.publicUrl, cookie) });
    const entries = async () => (await ctx.get(url('/catalog'))).json().entries as { id: string; origin: string; name: string }[];
    const design = async () => (await post('/catalog/template/analytics-panel/designs', {})).json().designId as string;
    return { ...ctx, admin, url, post, entries, design };
  }

  test('a design kept as a template is pending until an admin approves it, and then makes designs', async () => {
    const { post, admin, entries, design, get, url } = await setup();
    const kept = await post(`/designs/${await design()}/template`, { name: 'Panel del equipo' });
    expect(kept.statusCode).toBe(201);
    const { id } = kept.json();
    expect((await entries()).filter((entry) => entry.origin === 'user')).toEqual([]);
    expect((await post(`/catalog/template/${id}/designs`, {})).statusCode).toBe(404);

    expect((await post(`/catalog/own/${id}/review`, { version: 1, decision: 'approved' })).statusCode).toBe(403);
    expect((await post(`/catalog/own/${id}/review`, { version: 2, decision: 'approved' }, admin.cookie)).statusCode).toBe(409);
    expect((await post(`/catalog/own/${id}/review`, { version: 1, decision: 'approved' }, admin.cookie)).statusCode).toBe(200);

    expect((await entries()).filter((entry) => entry.origin === 'user')).toMatchObject([{ id, name: 'Panel del equipo' }]);
    expect((await post(`/catalog/template/${id}/designs`, {})).statusCode).toBe(201);
    expect((await get(url('/catalog/own'), admin.cookie)).json().canReview).toBe(true);
  });

  test('a rejection keeps its reason and is not offered', async () => {
    const { post, admin, entries, design, get, url } = await setup();
    const { id } = (await post(`/designs/${await design()}/template`, { name: 'Otro' })).json();
    expect((await post(`/catalog/own/${id}/review`, { version: 1, decision: 'rejected', reason: 'Falta contraste' }, admin.cookie)).statusCode).toBe(200);
    expect((await get(url(`/catalog/own/${id}`))).json()).toMatchObject({ status: 'rejected', reason: 'Falta contraste' });
    expect((await entries()).filter((entry) => entry.origin === 'user')).toEqual([]);
  });

  test('another organization’s template is neither read, approved nor used', async () => {
    const { post, admin, get, url } = await setup();
    const foreignOrg = await createOrganizationFixture(server.pg);
    const foreignProject = await createProjectFixture(server.pg, { orgId: foreignOrg.id });
    const foreign = await createTenantDb(server.pg.appPool).forOrg(foreignOrg.id).userContent.save({ projectId: foreignProject.id, createdBy: admin.id, type: 'template', name: 'Ajena', whenToUse: 'x', kinds: ['dashboard'], files: { 'index.html': '<p>secreto</p>' } });

    expect((await get(url(`/catalog/own/${foreign.id}`))).statusCode).toBe(404);
    expect((await get(url(`/catalog/template/${foreign.id}`))).statusCode).toBe(404);
    expect((await post(`/catalog/own/${foreign.id}/review`, { version: 1, decision: 'approved' }, admin.cookie)).statusCode).toBe(404);
    expect((await post(`/catalog/template/${foreign.id}/designs`, {})).statusCode).toBe(404);
  });
});

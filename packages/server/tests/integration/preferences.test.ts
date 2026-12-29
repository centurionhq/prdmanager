/**
 * WO-1050 (SDD-154, PRD-046 R15): a project's saved preferences, seen and deleted by who can build in it.
 */
import { createTenantDb } from '@prdm/db';
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import { mutationHeaders } from '../helpers/csrf.js';
import { useConstruirServer } from '../helpers/construir.js';

describe('project preferences API (WO-1050)', () => {
  const server = useConstruirServer();

  async function withPreferences() {
    const ctx = await server.setup(createFakeLlmClient([]));
    const repo = createTenantDb(server.pg.appPool).forOrg(ctx.org.id).preferences;
    const first = await repo.add({ projectId: ctx.project.id, text: 'Tablas densas.', createdBy: ctx.editor.id });
    const elsewhere = await repo.add({ projectId: ctx.otherProject.id, text: 'Otro proyecto.', createdBy: ctx.editor.id });
    const url = (slug?: string) => `${ctx.projectUrl(slug)}/construir/preferences`;
    const remove = async (id: string, cookie = ctx.editor.cookie) =>
      ctx.app.inject({ method: 'DELETE', url: `${url()}/${id}`, headers: await mutationHeaders(ctx.app, { host: new URL(server.publicUrl).host }, server.publicUrl, cookie) });
    return { ...ctx, repo, first, elsewhere, url, remove };
  }

  test('lists those of this project with who saved each', async () => {
    const { get, url, editor, first } = await withPreferences();
    const res = await get(url());
    expect(res.statusCode).toBe(200);
    const name = (await server.pg.ownerPool.query(`SELECT name FROM "user" WHERE id = $1`, [editor.id])).rows[0].name;
    expect(res.json()).toEqual({ preferences: [{ id: first.id, text: 'Tablas densas.', createdByName: name, createdAt: first.createdAt.toISOString() }] });
  });

  test('deletes one of this project, never one of another', async () => {
    const { remove, repo, project, otherProject, first, elsewhere } = await withPreferences();
    expect((await remove(elsewhere.id)).statusCode).toBe(404);
    expect((await remove('not-a-uuid')).statusCode).toBe(404);
    expect((await remove(first.id)).statusCode).toBe(200);
    expect(await repo.list(project.id)).toEqual([]);
    expect(await repo.list(otherProject.id)).toHaveLength(1);
    expect((await remove(first.id)).statusCode).toBe(404);
  });

  test('a viewer can neither see them nor delete them', async () => {
    const { get, url, remove, user, repo, project, first } = await withPreferences();
    const viewer = await user({ project: 'viewer' });
    expect((await get(url(), viewer.cookie)).statusCode).toBe(403);
    expect((await remove(first.id, viewer.cookie)).statusCode).toBe(403);
    expect(await repo.list(project.id)).toHaveLength(1);
  });
});

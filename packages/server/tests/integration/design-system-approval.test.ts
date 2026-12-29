/** WO-1008: only a project admin approves, and only an approved system becomes what the project designs with. */
import { openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import type { buildServer } from '../../src/build-server.js';
import { designSystemSetup } from '../helpers/design-system-setup.js';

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

async function withDraft() {
  const ctx = await designSystemSetup(pg, apps);
  const id = (await ctx.send('POST', '', { name: 'Acme' })).json().id as string;
  return { ...ctx, id };
}

describe('approving a design system (WO-1008)', () => {
  test('an admin approves the head, and who and when stay recorded', async () => {
    const { send, get, admin, id } = await withDraft();

    const res = await send('POST', `/${id}/approve`, { version: 1 });

    expect(res.json()).toMatchObject({ status: 'approved', approvedVersion: 1 });
    expect((await get(`/${id}/versions`)).json().versions[0]).toMatchObject({ approvedBy: admin.id, approvedAt: expect.any(String) });
  });

  test('approving an approved version again keeps who approved it and when', async () => {
    const { send, get, user, id } = await withDraft();
    await send('POST', `/${id}/approve`, { version: 1 });
    const first = (await get(`/${id}/versions`)).json().versions[0];
    const other = await user('admin');

    expect((await send('POST', `/${id}/approve`, { version: 1 }, other)).json()).toMatchObject({ status: 'approved', approvedVersion: 1 });

    expect((await get(`/${id}/versions`)).json().versions[0]).toEqual(first);
  });

  test('an editor, an agent token and a stale version are refused', async () => {
    const { app, host, env, send, user, org, project, id } = await withDraft();
    const editor = await user('editor');

    expect((await send('POST', `/${id}/approve`, { version: 1 }, editor)).statusCode).toBe(403);
    const bearer = await app.inject({
      method: 'POST',
      url: `/api/app/organizations/${org.slug}/projects/${project.slug}/design-systems/${id}/approve`,
      headers: { host, origin: env.publicUrl, authorization: 'Bearer prdm_pat_agent' },
      payload: { version: 1 },
    });
    expect([401, 403]).toContain(bearer.statusCode);
    await send('PATCH', `/${id}`, { expectedVersion: 1, rules: 'x' });
    expect((await send('POST', `/${id}/approve`, { version: 1 })).statusCode).toBe(409);
  });

  test('a draft cannot be chosen; an approved one only by an admin', async () => {
    const { send, user, id } = await withDraft();
    const editor = await user('editor');

    expect((await send('PUT', '/active', { id })).statusCode).toBe(409);
    await send('POST', `/${id}/approve`, { version: 1 });
    expect((await send('PUT', '/active', { id }, editor)).statusCode).toBe(403);
    expect((await send('PUT', '/active', { id })).statusCode).toBe(200);
    // Nor can an editor take the project off its own system.
    expect((await send('PUT', '/active', { id: 'clean' }, editor)).statusCode).toBe(403);
    expect((await send('PUT', '/active', { id: 'clean' })).statusCode).toBe(200);
    expect((await send('PUT', '/active', { id: 'mono' }, editor)).statusCode).toBe(200);
    expect((await send('PUT', '/active', { id: '6f1c2b5e-9a1d-4a8b-9e57-1c0f5f0b7d11' })).statusCode).toBe(404);
  });
});

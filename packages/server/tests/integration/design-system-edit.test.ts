/** WO-1007: editing a project's design systems, with versions, going back, permissions and hostile markup. */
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

const colors = (accent: string) => ({ color: { light: { '--accent': accent }, dark: {} }, typography: {}, spacing: {}, radius: {}, shadow: {} });

async function withSystem() {
  const ctx = await designSystemSetup(pg, apps);
  const created = await ctx.send('POST', '', { name: 'Acme' });
  expect(created.statusCode).toBe(201);
  return { ...ctx, id: created.json().id as string };
}

describe('editing a design system (WO-1007)', () => {
  test('creates a blank draft, or a copy of a shipped one', async () => {
    const { send } = await designSystemSetup(pg, apps);

    expect((await send('POST', '', { name: 'Blank' })).json()).toMatchObject({ name: 'Blank', version: 1, status: 'draft', origin: { kind: 'manual' } });
    const copy = (await send('POST', '', { name: 'Mine', from: 'clean' })).json();
    expect(copy).toMatchObject({ name: 'Mine', origin: { kind: 'manual', ref: 'clean' } });
    expect(copy.document.tokens.color.light['--accent']).toBe('#111111');
    expect((await send('POST', '', { name: 'x', from: 'nope' })).statusCode).toBe(404);
    expect((await send('PATCH', '/clean', { expectedVersion: 1, rules: 'x' })).statusCode).toBe(404);
  });

  test('a change adds a version and keeps the parts it does not name', async () => {
    const { send, get, id } = await withSystem();

    expect((await send('PATCH', `/${id}`, { expectedVersion: 1, tokens: colors('#2563eb') })).json()).toMatchObject({ version: 2 });
    const third = await send('PATCH', `/${id}`, { expectedVersion: 2, rules: 'One accent.', voice: 'Plain.' });
    expect(third.json()).toMatchObject({ version: 3, document: { rules: 'One accent.', voice: 'Plain.', tokens: colors('#2563eb') } });
    expect((await get(`/${id}/versions`)).json().versions.map((v: { version: number }) => v.version)).toEqual([3, 2, 1]);
  });

  test('refuses a stale version, an invalid token and an empty change', async () => {
    const { send, id } = await withSystem();
    await send('PATCH', `/${id}`, { expectedVersion: 1, rules: 'a' });

    expect((await send('PATCH', `/${id}`, { expectedVersion: 1, rules: 'b' })).statusCode).toBe(409);
    expect((await send('PATCH', `/${id}`, { expectedVersion: 2, tokens: colors('url(x)') })).statusCode).toBe(400);
    expect((await send('PATCH', `/${id}`, { expectedVersion: 2 })).statusCode).toBe(400);
    expect((await send('PATCH', `/${id}`, { expectedVersion: 2, status: 'approved' })).statusCode).toBe(400);
  });

  test('going back writes the earlier version again', async () => {
    const { send, id } = await withSystem();
    await send('PATCH', `/${id}`, { expectedVersion: 1, rules: 'two' });
    await send('PATCH', `/${id}`, { expectedVersion: 2, rules: 'three' });

    expect((await send('POST', `/${id}/undo`, { expectedVersion: 3 })).json()).toMatchObject({ version: 4, document: { rules: 'two' } });
    expect((await send('POST', `/${id}/undo`, { expectedVersion: 4, version: 1 })).json()).toMatchObject({ version: 5, document: { rules: '' } });
    expect((await send('POST', `/${id}/undo`, { expectedVersion: 3 })).statusCode).toBe(409);
    expect((await send('POST', `/${id}/undo`, { expectedVersion: 5, version: 5 })).statusCode).toBe(400);
  });

  test('a hostile component is stored cleaned', async () => {
    const { send, id } = await withSystem();
    const markup = '<style>@import "https://evil.example/a.css"; .a{background:url(https://evil.example/p)}</style><script>alert(1)</script><button class="a" onclick="alert(1)">Go</button><iframe src="https://evil.example"></iframe><img src="https://evil.example/x.png">';

    const res = await send('PATCH', `/${id}`, { expectedVersion: 1, components: [{ name: 'button', description: '', markup }] });

    const stored = res.json().document.components[0].markup as string;
    expect(stored).toContain('<button class="a">Go</button>');
    expect(stored).not.toMatch(/evil|<script|onclick|<iframe|@import/);
  });

  test('a viewer reads the history and changes nothing', async () => {
    const { send, get, user, id } = await withSystem();
    const viewer = await user('viewer');

    expect((await get(`/${id}/versions`, viewer)).statusCode).toBe(200);
    expect((await send('POST', '', { name: 'x' }, viewer)).statusCode).toBe(403);
    expect((await send('PATCH', `/${id}`, { expectedVersion: 1, rules: 'x' }, viewer)).statusCode).toBe(403);
    expect((await send('POST', `/${id}/undo`, { expectedVersion: 2 }, viewer)).statusCode).toBe(403);
    expect((await send('PATCH', `/${id}`, { expectedVersion: 1, rules: 'x' }, await user('editor'))).statusCode).toBe(200);
  });
});

/** WO-1009: the preview serves a design with the project's current tokens, without rewriting the design. */
import { createTenantDb } from '@prdm/db';
import { openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import type { buildServer } from '../../src/build-server.js';
import { createPreviewServer } from '../../src/preview/listener.js';
import { mutationHeaders } from '../helpers/csrf.js';
import { designSystemSetup } from '../helpers/design-system-setup.js';

const apps: ReturnType<typeof buildServer>[] = [];
const listeners: ReturnType<typeof createPreviewServer>[] = [];
let pg: PgTestDb;

beforeAll(async () => {
  pg = await openTestPg();
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  for (const server of listeners.splice(0)) server.close();
  await truncateAll(pg.ownerPool);
});

afterAll(async () => {
  await pg.close();
});

const APP_TOKENS = join(import.meta.dirname, '../../../app/src/styles/tokens.css');
const DESIGN = '<!DOCTYPE html><html><head><style>:root{--accent:#ff0000}</style></head><body><p data-cn-id="a">Hola</p></body></html>';
const tokens = (accent: string) => ({ color: { light: { '--accent': accent }, dark: {} }, typography: {}, spacing: {}, radius: {}, shadow: {} });

async function setup() {
  const ctx = await designSystemSetup(pg, apps, { preview: { url: 'https://preview.example.test', port: 0 } });
  const designs = createTenantDb(pg.appPool).forOrg(ctx.org.id).designs;
  const design = await designs.create({ projectId: ctx.project.id, title: 'x', kind: 'web_prototype', createdBy: ctx.admin.id });
  await designs.withLockedDesign(design.id, async (locked) => {
    await locked.putFile({ path: 'index.html', content: DESIGN, createdBy: ctx.admin.id });
    await locked.addRevision({ origin: 'agent', summary: 'x', createdBy: ctx.admin.id });
  });
  const server = createPreviewServer({ pool: pg.appPool, secret: ctx.env.betterAuthSecret, appOrigin: ctx.env.publicUrl });
  listeners.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const served = async () => {
    const link = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/organizations/${ctx.org.slug}/projects/${ctx.project.slug}/designs/${design.id}/preview`,
      headers: await mutationHeaders(ctx.app, { host: ctx.host }, ctx.env.publicUrl, ctx.admin.cookie),
      payload: {},
    });
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${new URL(link.json().url).pathname}`);
    return res.text();
  };
  const revision = async () => (await designs.findById(design.id))!.revision;
  return { ...ctx, served, revision };
}

describe('design system tokens in the preview (WO-1009)', () => {
  test('changing and approving a token changes what is served, not the design, nor the interface', async () => {
    const before = await readFile(APP_TOKENS, 'utf8');
    const { send, served, revision } = await setup();
    expect(await served()).not.toContain('data-cn-tokens');

    const id = (await send('POST', '', { name: 'Acme' })).json().id as string;
    await send('PATCH', `/${id}`, { expectedVersion: 1, tokens: tokens('#2563eb') });
    await send('POST', `/${id}/approve`, { version: 2 });
    await send('PUT', '/active', { id });
    const first = await served();
    expect(first).toContain('--accent: #2563eb');
    // After the design's own, so that it wins; before the bridge, which keeps working.
    expect(first.indexOf('data-cn-tokens')).toBeGreaterThan(first.indexOf('--accent:#ff0000'));
    expect(first).toMatch(/<style data-cn-tokens="">[^<]*<\/style><\/head>/);

    await send('PATCH', `/${id}`, { expectedVersion: 2, tokens: tokens('#16a34a') });
    expect(await served()).toContain('--accent: #2563eb');
    await send('POST', `/${id}/approve`, { version: 3 });
    expect(await served()).toContain('--accent: #16a34a');

    expect(await revision()).toBe(1);
    expect(await readFile(APP_TOKENS, 'utf8')).toBe(before);
  });
});

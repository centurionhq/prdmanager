/** Storage of the comments on a design (SDD-142, WO-957). */
import { createTenantDb } from '@prdm/db';
import { createOrganizationFixture, openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { setupDesign } from '../helpers/design.js';

const apps: { close(): Promise<void> }[] = [];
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

describe('design comments repository', () => {
  test('keeps who said what about which anchor, and moves its status', async () => {
    const { app, design, editor, tenant } = await setupDesign(pg);
    apps.push(app);
    const anchor = { type: 'element', elementId: 'title' } as const;

    const made = await tenant.designComments.create({ designId: design.id, path: 'index.html', anchor, snapshot: { tag: 'h1' }, body: 'más grande', createdBy: editor.id });

    expect(await tenant.designComments.list(design.id)).toMatchObject([{ id: made.id, anchor, snapshot: { tag: 'h1' }, body: 'más grande', status: 'open', createdBy: editor.id, authorName: expect.any(String), resolvedAt: null }]);
    expect(await tenant.designComments.setStatus(design.id, made.id, 'resolved', editor.id)).toMatchObject({ status: 'resolved', resolvedBy: editor.id, resolvedAt: expect.any(Date) });
    expect(await tenant.designComments.setStatus(design.id, made.id, 'open', editor.id)).toMatchObject({ status: 'open', resolvedBy: null, resolvedAt: null });
  });

  test('is of one organization, and nothing in the application can delete a comment', async () => {
    const { app, design, editor, tenant } = await setupDesign(pg);
    apps.push(app);
    const made = await tenant.designComments.create({ designId: design.id, path: 'index.html', anchor: { type: 'point', x: 0, y: 0 }, snapshot: {}, body: 'acá', createdBy: editor.id });
    const other = createTenantDb(pg.appPool).forOrg((await createOrganizationFixture(pg)).id).designComments;

    expect(await other.list(design.id)).toEqual([]);
    expect(await other.setStatus(design.id, made.id, 'resolved', editor.id)).toBeNull();
    await expect(pg.appPool.query('DELETE FROM design_comments')).rejects.toThrow(/permission denied/);
  });
});

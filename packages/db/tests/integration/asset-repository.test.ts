/** Attached files (SDD-155, WO-1060): bounded per conversation and per organization, isolated, as `prdm_app`. */
import { createTenantDb, withTenantTx, type NewAttachment } from '@prdm/db';
import { createOrganizationFixture, createProjectFixture, createUserFixture, openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';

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

const LIMITS = { maxPerConversation: 3, maxBytesPerConversation: 100, maxBytesPerOrg: 150 };

async function fixture() {
  const org = await createOrganizationFixture(pg);
  const project = await createProjectFixture(pg, { orgId: org.id });
  const user = await createUserFixture(pg);
  const repos = createTenantDb(pg.appPool).forOrg(org.id);
  const conversation = async () => (await repos.agent.conversations.create({ projectId: project.id, ownerId: user.id, origin: 'construir' })).id;
  const file = (conversationId: string, over: Partial<NewAttachment> = {}): NewAttachment => ({
    conversationId,
    uploadedBy: user.id,
    name: 'foto.png',
    mediaType: 'image/png',
    content: Buffer.alloc(10, 1),
    width: 4,
    height: 2,
    extractedText: null,
    assetStem: 'foto',
    assetExtension: 'png',
    ...over,
  });
  return { orgId: org.id, attachments: repos.attachments, conversation, file };
}

describe('attachments (WO-1060)', () => {
  test('keeps a file with what is known of it, listed without its content', async () => {
    const { attachments, conversation, file } = await fixture();
    const id = await conversation();

    const added = await attachments.add(file(id), LIMITS);

    expect(added).toMatchObject({ name: 'foto.png', bytes: 10, width: 4, path: 'assets/foto.png', hasText: false });
    expect(added).not.toHaveProperty('content');
    expect(await attachments.list(id)).toEqual([added]);
    expect((await attachments.read((added as { id: string }).id))!.content).toEqual(Buffer.alloc(10, 1));
  });

  test('two images of the same name get paths of their own; other files get none', async () => {
    const { attachments, conversation, file } = await fixture();
    const id = await conversation();

    await attachments.add(file(id), LIMITS);
    expect(await attachments.add(file(id), LIMITS)).toMatchObject({ path: 'assets/foto-2.png' });
    expect(await attachments.add(file(id, { assetStem: null, assetExtension: null, extractedText: 'hola' }), LIMITS)).toMatchObject({ path: null, hasText: true });
  });

  test('is bounded in number and bytes per conversation, and in bytes per organization', async () => {
    const { attachments, conversation, file } = await fixture();
    const one = await conversation();
    const two = await conversation();
    const bytes = (n: number) => ({ content: Buffer.alloc(n) });

    expect(await attachments.add(file(one, bytes(101)), LIMITS)).toBe('conversation_full');
    for (const _ of [1, 2, 3]) await attachments.add(file(one, bytes(30)), LIMITS);
    expect(await attachments.add(file(one, bytes(1)), LIMITS)).toBe('conversation_full');
    expect(await attachments.add(file(two, bytes(70)), LIMITS)).toBe('organization_full');
    expect(await attachments.add(file(two, bytes(60)), LIMITS)).toMatchObject({ bytes: 60 });
  });

  test('uploads at once cannot pass the caps together', async () => {
    const { attachments, conversation, file } = await fixture();
    const id = await conversation();

    const results = await Promise.all([1, 2, 3, 4].map(() => attachments.add(file(id, { content: Buffer.alloc(40) }), LIMITS)));

    expect(results.filter((result) => typeof result === 'object')).toHaveLength(2);
  });

  test('can be removed', async () => {
    const { attachments, conversation, file } = await fixture();
    const id = await conversation();
    const added = (await attachments.add(file(id), LIMITS)) as { id: string };

    expect(await attachments.remove(added.id)).toBe(true);
    expect(await attachments.list(id)).toEqual([]);
  });

  test('another organization neither sees, removes nor adds to it', async () => {
    const one = await fixture();
    const two = await fixture();
    const id = await one.conversation();
    const added = (await one.attachments.add(one.file(id), LIMITS)) as { id: string };

    expect(await two.attachments.read(added.id)).toBeNull();
    expect(await two.attachments.list(id)).toEqual([]);
    expect(await two.attachments.remove(added.id)).toBe(false);
    await expect(two.attachments.add(two.file(id), LIMITS)).rejects.toThrow();
    const seen = await withTenantTx(pg.appPool, two.orgId, (tx) => tx.execute(sql`SELECT id FROM attachments`));
    expect(seen.rows).toEqual([]);
    expect((await pg.appPool.query('SELECT id FROM attachments')).rows).toEqual([]);
  });
});

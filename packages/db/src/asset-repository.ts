/**
 * Attached files (SDD-155; WO-1060). The caps of a conversation and of an organization are checked and the
 * file written under one lock, so uploads at once cannot pass them together.
 */
import { asc, eq, isNotNull, sql, and } from 'drizzle-orm';
import type { Pool } from 'pg';
import type { PgDatabase } from './pool.js';
import { attachments } from './schema/asset.js';
import { withTenantTx } from './tenant.js';

export type AttachmentRecord = typeof attachments.$inferSelect;
export type AttachmentMeta = Omit<AttachmentRecord, 'content' | 'extractedText'> & { hasText: boolean };

export interface NewAttachment {
  conversationId: string;
  uploadedBy: string;
  name: string;
  mediaType: string;
  content: Buffer;
  width: number | null;
  height: number | null;
  extractedText: string | null;
  /** For an image, the name its path is made of; `null` for anything else. */
  assetStem: string | null;
  assetExtension: string | null;
}

export interface AttachmentLimits {
  maxPerConversation: number;
  maxBytesPerConversation: number;
  maxBytesPerOrg: number;
}

export type AttachmentRefusal = 'conversation_full' | 'organization_full';

export interface AttachmentsRepository {
  add(input: NewAttachment, limits: AttachmentLimits): Promise<AttachmentMeta | AttachmentRefusal>;
  /** Oldest first, without content. */
  list(conversationId: string): Promise<AttachmentMeta[]>;
  read(id: string): Promise<AttachmentRecord | null>;
  remove(id: string): Promise<boolean>;
}

const metaColumns = {
  id: attachments.id,
  orgId: attachments.orgId,
  conversationId: attachments.conversationId,
  name: attachments.name,
  mediaType: attachments.mediaType,
  bytes: attachments.bytes,
  width: attachments.width,
  height: attachments.height,
  path: attachments.path,
  uploadedBy: attachments.uploadedBy,
  createdAt: attachments.createdAt,
  hasText: sql<boolean>`${attachments.extractedText} IS NOT NULL`,
};

async function freePath(tx: PgDatabase, conversationId: string, stem: string, extension: string): Promise<string> {
  const taken = new Set(
    (await tx.select({ path: attachments.path }).from(attachments).where(and(eq(attachments.conversationId, conversationId), isNotNull(attachments.path)))).map((row) => row.path),
  );
  for (let number = 1; ; number += 1) {
    const path = `assets/${stem}${number === 1 ? '' : `-${number}`}.${extension}`;
    if (!taken.has(path)) return path;
  }
}

export function buildAttachmentsRepository(pool: Pool, orgId: string): AttachmentsRepository {
  const inTenant = <T>(work: (tx: PgDatabase) => Promise<T>) => withTenantTx(pool, orgId, work);
  const totals = async (tx: PgDatabase, conversationId?: string) => {
    const [row] = await tx
      .select({ count: sql<number>`count(*)::int`, bytes: sql<string>`coalesce(sum(${attachments.bytes}), 0)` })
      .from(attachments)
      .where(conversationId ? eq(attachments.conversationId, conversationId) : undefined);
    return { count: row!.count, bytes: Number(row!.bytes) };
  };

  return {
    add: ({ assetStem, assetExtension, ...input }, limits) =>
      inTenant(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`prdm:attachments:${orgId}`}))`);
        const size = input.content.length;
        const conversation = await totals(tx, input.conversationId);
        if (conversation.count >= limits.maxPerConversation || conversation.bytes + size > limits.maxBytesPerConversation) return 'conversation_full';
        if ((await totals(tx)).bytes + size > limits.maxBytesPerOrg) return 'organization_full';
        const path = assetStem && assetExtension ? await freePath(tx, input.conversationId, assetStem, assetExtension) : null;
        const [row] = await tx
          .insert(attachments)
          .values({ orgId, ...input, bytes: size, path })
          .returning(metaColumns);
        return row!;
      }),
    list: (conversationId) => inTenant((tx) => tx.select(metaColumns).from(attachments).where(eq(attachments.conversationId, conversationId)).orderBy(asc(attachments.createdAt), asc(attachments.id))),
    read: (id) => inTenant(async (tx) => (await tx.select().from(attachments).where(eq(attachments.id, id)))[0] ?? null),
    remove: (id) => inTenant(async (tx) => (await tx.delete(attachments).where(eq(attachments.id, id)).returning({ id: attachments.id })).length > 0),
  };
}

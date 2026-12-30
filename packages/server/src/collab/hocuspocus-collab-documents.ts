/**
 * {@link CollabDocuments} over the embedded Hocuspocus. A direct connection's `transact` never goes through
 * `beforeSync`, so each write logs its own `doc_updates` row, committed *before* the update reaches the live
 * document and gets broadcast (WO-218).
 */
import { createHash } from 'node:crypto';
import type { Connection, Hocuspocus } from '@hocuspocus/server';
import { desc, eq, sql } from 'drizzle-orm';
import type { Pool } from 'pg';
import * as Y from 'yjs';
import { decodeUpdateRanges } from '@prdm/collab';
import { assertNodeOwnsCollab, schema, withTenantTx } from '@prdm/db';
import type { CollabDocumentContext } from './authenticate.js';
import type { CollabAuthor, CollabDocumentRef, CollabDocuments, CollabWrite } from './collab-documents.js';
import { formatDocumentName } from './document-name.js';

const DOC_UPDATES_LOCK_SALT = 0x5044_5530; // 'PDU0' — same salt/keyspace as ./doc-update-writer.ts.

class RevisionChangedError extends Error {}

/** State vector plus delete set, so a deletion changes it too, and reloading the document does not. */
function revisionOf(doc: Y.Doc): string {
  return createHash('sha256').update(Y.encodeSnapshot(Y.snapshot(doc))).digest('base64url');
}

function attributionOf(author: CollabAuthor): { userId: string | null; onBehalfOf: string | null; agentId: string | null } {
  return {
    userId: author.kind === 'user' ? author.userId : null,
    onBehalfOf: author.kind === 'agent' ? author.onBehalfOf : null,
    agentId: author.kind === 'agent' ? author.agentId : null,
  };
}

/** `stillWritable` runs last, inside the transaction: when it says no, the row is rolled back. */
async function logUpdate(pool: Pool, ref: CollabDocumentRef, { update, clientId, author }: CollabWrite, stillWritable: () => boolean): Promise<void> {
  const { orgId, documentId } = ref;
  const { structRanges, deleteRanges } = decodeUpdateRanges(update);
  await withTenantTx(pool, orgId, async (tx) => {
    await assertNodeOwnsCollab(tx);
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${documentId}::text, ${DOC_UPDATES_LOCK_SALT}))`);
    const [latest] = await tx.select({ seq: schema.docUpdates.seq }).from(schema.docUpdates).where(eq(schema.docUpdates.documentId, documentId)).orderBy(desc(schema.docUpdates.seq)).limit(1);

    await tx.insert(schema.docUpdates).values({
      orgId,
      documentId,
      seq: (latest?.seq ?? 0) + 1,
      actorKind: author.kind,
      ...attributionOf(author),
      connectionId: null,
      update: Buffer.from(update),
      structRanges,
      deleteRanges,
    });
    // Bindings only ever map a *user's* client id to who typed; an agent's or the engine's has none.
    if (author.kind === 'user') {
      await tx
        .insert(schema.docClientBindings)
        .values({ documentId, orgId, clientId: String(clientId), userId: author.userId, actorKind: 'user' })
        .onConflictDoNothing({ target: [schema.docClientBindings.documentId, schema.docClientBindings.clientId] });
    }
    if (!stillWritable()) throw new RevisionChangedError();
  });
}

export function createHocuspocusCollabDocuments(pool: Pool, hocuspocus: Hocuspocus): CollabDocuments {
  return {
    async open(ref, use) {
      const documentName = formatDocumentName(ref.projectId, ref.documentId);
      const direct = await hocuspocus.openDirectConnection(documentName, {});
      try {
        const live = direct.document;
        if (!live) throw new Error(`direct connection to ${documentName} has no document`);
        return await use({
          async read() {
            return { state: Y.encodeStateAsUpdate(live), revision: revisionOf(live) };
          },
          async write(write) {
            const { ifRevision, update } = write;
            try {
              await logUpdate(pool, ref, write, () => ifRevision === undefined || revisionOf(live) === ifRevision);
            } catch (error) {
              if (error instanceof RevisionChangedError) return false;
              throw error;
            }
            // Whatever is typed from the check above to here merges with the update, as any two edits do.
            await direct.transact((doc) => Y.applyUpdate(doc, update));
            return true;
          },
        });
      } finally {
        await direct.disconnect();
      }
    },

    broadcast(ref, message) {
      hocuspocus.documents.get(formatDocumentName(ref.projectId, ref.documentId))?.broadcastStateless(message);
    },

    closeConnections({ userId, projectId, documentId }) {
      hocuspocus.documents.forEach((document) => {
        document.connections.forEach((_meta, connection) => {
          const { context } = connection as Connection<Partial<CollabDocumentContext>>;
          if (userId !== undefined && context?.userId !== userId) return;
          if (projectId !== undefined && context?.projectId !== projectId) return;
          if (documentId !== undefined && context?.documentId !== documentId) return;
          connection.close();
        });
      });
    },
  };
}

/**
 * The server transaction attributed to the agent (SDD-009, WO-174; extracted by WO-897 so Construir's
 * direct writes share it, ADR-012 D3).
 *
 * Same "direct connection + scratch doc with a fresh client id, diffed against the live document's state
 * vector, written durably *before* the live document ever changes" pattern as `./restore.ts` (its module
 * doc comment explains why a direct connection has to do this itself). The logged update carries actor
 * `agent:deepseek` on behalf of a person, never a user's own authorship.
 *
 * Permissions, the document's read-only freeze and versions are the caller's job: check the first two
 * inside `prepare`, against the scratch clone of the actual live document.
 */
import { desc, eq, sql } from 'drizzle-orm';
import * as Y from 'yjs';
import type { Hocuspocus } from '@hocuspocus/server';
import type { Pool } from 'pg';
import { createDocumentYDoc, decodeUpdateRanges } from '@prdm/collab';
import { schema, withTenantTx } from '@prdm/db';
import { formatDocumentName } from './document-name.js';

export const AGENT_ACTOR_ID = 'agent:deepseek';

const DOC_UPDATES_LOCK_SALT = 0x5044_5530; // 'PDU0' — same salt/keyspace as ./doc-update-writer.js and ./restore.js.

export interface ApplyAgentUpdateInput {
  orgId: string;
  projectId: string;
  documentId: string;
  /** The person the agent writes for. */
  onBehalfOf: string;
  /** Receives a clone of the live document and returns the change to make to it, or `null` to write
   * nothing. The change runs inside one transaction. */
  prepare(scratch: Y.Doc): Promise<((doc: Y.Doc) => void) | null>;
}

function freshClientId(): number {
  return Math.floor(Math.random() * 2 ** 32);
}

async function logAgentUpdate(pool: Pool, input: ApplyAgentUpdateInput, update: Uint8Array): Promise<void> {
  const { orgId, documentId, onBehalfOf } = input;
  const { structRanges, deleteRanges } = decodeUpdateRanges(update);
  await withTenantTx(pool, orgId, async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${documentId}::text, ${DOC_UPDATES_LOCK_SALT}))`);
    const [latest] = await tx.select({ seq: schema.docUpdates.seq }).from(schema.docUpdates).where(eq(schema.docUpdates.documentId, documentId)).orderBy(desc(schema.docUpdates.seq)).limit(1);

    await tx.insert(schema.docUpdates).values({
      orgId,
      documentId,
      seq: (latest?.seq ?? 0) + 1,
      actorKind: 'agent',
      userId: null,
      onBehalfOf,
      agentId: AGENT_ACTOR_ID,
      connectionId: null,
      update: Buffer.from(update),
      structRanges,
      deleteRanges,
    });
    // No doc_client_bindings row (mirrors ./doc-update-writer.js's own note): bindings only ever bind a
    // *user's* client id to look up who's typing live — an agent-attributed server transaction is
    // never itself a live connection.
  });
}

/** `false` when `prepare` declined and nothing was written. */
export async function applyAgentUpdate(pool: Pool, hocuspocus: Hocuspocus, input: ApplyAgentUpdateInput): Promise<boolean> {
  const documentName = formatDocumentName(input.projectId, input.documentId);
  const direct = await hocuspocus.openDirectConnection(documentName, {});
  try {
    const liveDocument = direct.document;
    if (!liveDocument) throw new Error(`direct connection to ${documentName} has no document`);

    const before = Y.encodeStateVector(liveDocument);
    const scratch = createDocumentYDoc();
    Y.applyUpdate(scratch, Y.encodeStateAsUpdate(liveDocument));
    scratch.clientID = freshClientId();

    const change = await input.prepare(scratch);
    if (!change) {
      scratch.destroy();
      return false;
    }
    scratch.transact(() => change(scratch), AGENT_ACTOR_ID);

    const update = Y.encodeStateAsUpdate(scratch, before);
    scratch.destroy();

    if (update.length > 0) {
      await logAgentUpdate(pool, input, update);
      await direct.transact((doc) => Y.applyUpdate(doc, update, AGENT_ACTOR_ID));
    }
    return true;
  } finally {
    await direct.disconnect();
  }
}

/**
 * The server transaction attributed to the agent (SDD-009, WO-174; extracted by WO-897 so Construir's
 * direct writes share it, ADR-012 D3).
 *
 * Same "direct connection + scratch doc with a fresh client id, whose own transaction update is captured, written durably *before* the live document ever changes" pattern as `./restore.ts` (its module
 * doc comment explains why a direct connection has to do this itself). The logged update carries actor
 * `agent:deepseek` on behalf of a person, never a user's own authorship.
 *
 * Permissions, the document's read-only freeze and versions are the caller's job: await the first two in
 * `prepare`, and check anything about the document's content in the change it returns, which runs
 * synchronously against a clone taken after those awaits, so nothing can be typed in between.
 */
import { desc, eq, sql } from 'drizzle-orm';
import * as Y from 'yjs';
import type { Hocuspocus } from '@hocuspocus/server';
import type { Pool } from 'pg';
import { createDocumentYDoc, decodeUpdateRanges } from '@prdm/collab';
import { schema, withTenantTx } from '@prdm/db';
import { captureUpdate } from './capture-update.js';
import { formatDocumentName } from './document-name.js';

export const AGENT_ACTOR_ID = 'agent:deepseek';

const DOC_UPDATES_LOCK_SALT = 0x5044_5530; // 'PDU0' — same salt/keyspace as ./doc-update-writer.js and ./restore.js.

export interface ApplyAgentUpdateInput {
  orgId: string;
  projectId: string;
  documentId: string;
  /** The person the agent writes for. */
  onBehalfOf: string;
  /** Does the asynchronous checks and returns the change to make, or `null` to write nothing. */
  prepare(): Promise<AgentChange | null>;
}

/** Runs inside one transaction, on a clone of the live document; returning `false` writes nothing. */
export type AgentChange = (doc: Y.Doc) => boolean | void;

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

/** `false` when `prepare` or the change declined and nothing was written. */
export async function applyAgentUpdate(pool: Pool, hocuspocus: Hocuspocus, input: ApplyAgentUpdateInput): Promise<boolean> {
  const documentName = formatDocumentName(input.projectId, input.documentId);
  const direct = await hocuspocus.openDirectConnection(documentName, {});
  try {
    const liveDocument = direct.document;
    if (!liveDocument) throw new Error(`direct connection to ${documentName} has no document`);

    const change = await input.prepare();
    if (!change) return false;

    // No `await` between the clone and the captured change: see the module doc comment.
    const scratch = createDocumentYDoc();
    Y.applyUpdate(scratch, Y.encodeStateAsUpdate(liveDocument));
    scratch.clientID = freshClientId();
    let declined = false;
    const update = captureUpdate(scratch, () => scratch.transact(() => void (declined = change(scratch) === false), AGENT_ACTOR_ID));
    scratch.destroy();
    if (declined) return false;

    if (update) {
      await logAgentUpdate(pool, input, update);
      await direct.transact((doc) => Y.applyUpdate(doc, update, AGENT_ACTOR_ID));
    }
    return true;
  } finally {
    await direct.disconnect();
  }
}

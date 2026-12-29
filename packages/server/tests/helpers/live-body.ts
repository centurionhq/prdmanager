/** The live working copy of a document, and a person typing into it (as a collab client would). */
import { BODY_ROOT, decodeUpdateRanges, projectDoc } from '@prdm/collab';
import type { PgTestDb } from '@prdm/testkit';
import * as Y from 'yjs';
import { createLiveYDocCache, reconstructLiveYDoc } from '../../src/collab/reconstruct-ydoc.js';

async function liveDoc(pg: PgTestDb, orgId: string, documentId: string): Promise<Y.Doc> {
  return (await reconstructLiveYDoc(pg.appPool, orgId, documentId, createLiveYDocCache())).ydoc;
}

export async function liveBody(pg: PgTestDb, orgId: string, documentId: string): Promise<string> {
  return projectDoc(await liveDoc(pg, orgId, documentId)).body;
}

/** `userId` records it as that person's typing, as a session of theirs would. */
export async function typeByHand(pg: PgTestDb, orgId: string, documentId: string, mutate: (body: Y.Text) => void, userId: string | null = null): Promise<void> {
  const doc = new Y.Doc({ gc: false });
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(await liveDoc(pg, orgId, documentId)));
  const before = Y.encodeStateVector(doc);
  mutate(doc.getText(BODY_ROOT));
  const update = Buffer.from(Y.encodeStateAsUpdate(doc, before));
  const { structRanges, deleteRanges } = decodeUpdateRanges(update);
  await pg.ownerPool.query(
    `INSERT INTO doc_updates (org_id, document_id, seq, actor_kind, user_id, struct_ranges, delete_ranges, update)
     SELECT $1, $2, COALESCE(MAX(seq), 0) + 1, $6, $7, $3, $4, $5 FROM doc_updates WHERE document_id = $2`,
    [orgId, documentId, JSON.stringify(structRanges), JSON.stringify(deleteRanges), update, userId === null ? 'system' : 'user', userId],
  );
}

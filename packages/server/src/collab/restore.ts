/**
 * Version restore as a server-attributed transaction (SDD-008 §"Versiones": "Restaurar reconstruye con
 * Y.createDocFromSnapshot y aplica la diferencia como transacción de servidor atribuida al usuario que
 * restaura (no se reescribe la historia)").
 *
 * A server-side write never goes through `beforeSync` (`./attribution.js`/`./anti-spoofing.js`, WO-149/150),
 * so `CollabDocuments.write` logs its own `doc_updates`/`doc_client_bindings` row.
 *
 * WO-218 (security review #2, HIGH): that durable write must happen *before* the content ever reaches
 * the live `Document` and gets broadcast, not after — otherwise a crash between the two steps leaves
 * restored content live and already seen by every connected client with no attribution row to show for
 * it, a governance-audit-trail gap. `Document.handleUpdate` (confirmed against the installed 4.7.0
 * source) broadcasts synchronously off the `Y.Doc`'s own `update` event, which fires the instant
 * `document.transact()` runs — there is no hook here to gate on the way `beforeSync` gates the normal
 * live-edit path (`./attribution.js`'s own doc comment), so the only way to get the same "durable write
 * strictly before broadcast" invariant is to never call `direct.transact` until the write has already
 * committed. That means the update bytes have to be computed *before* touching the live document at all:
 * a scratch `Y.Doc` is cloned from the live document's current state (never mutating it), carries the
 * same fresh client id the restore is about to claim, and has the restored projection applied to it —
 * the scratch transaction's own update (`./capture-update.js`) is what applying the same projection
 * directly to the live document would have produced, since Yjs updates are deterministic in
 * (clientId, clock) terms. Only after that diff's `doc_updates`/`doc_client_bindings` row is committed is
 * it actually merged into the live document via `Y.applyUpdate`, which is what finally triggers the
 * broadcast.
 *
 * Per SDD-008's "cada transacción de servidor usa un client id nuevo": the *scratch* doc (never the live
 * one — see above) gets a fresh random client id before the restored projection is applied to it, so this
 * restore's inserted structs get their own identity distinct from anything else ever written to this
 * document, live or historical — exactly what {@link computeBlame} needs to attribute only the lines this
 * restore actually touched to the restoring user. The live `Document`'s own `clientID` is deliberately
 * left untouched: the merged-in structs already carry the scratch doc's client id regardless of the live
 * document's own, and reassigning it before an `applyUpdate` under that same fresh id would make `yjs`
 * itself think a second peer is using its own identity — confirmed against the installed 4.7.0 source,
 * `Doc`'s own `transact` reassigns `clientID` and logs `"Changed the client-id because another client
 * seems to be using it"` whenever a non-local transaction (which `Y.applyUpdate` always forces) touches
 * the doc's own current client id.
 */
import { and, eq } from 'drizzle-orm';
import * as Y from 'yjs';
import type { CollabDocuments } from './collab-documents.js';
import type { Pool } from 'pg';
import { applyProjection, createDocumentYDoc, decodeUpdateRanges, projectDoc } from '@prdm/collab';
import { schema, withTenantTx, type DocumentVersionRecord } from '@prdm/db';
import { captureUpdate } from './capture-update.js';
import { captureDocumentVersion } from './versions.js';
import { reconstructLiveYDoc } from './reconstruct-ydoc.js';

/** A fresh, unregistered 32-bit Yjs client id — same generation shape `yjs` itself uses internally
 * (`Math.floor(Math.random() * 2**32)`; `generateNewClientId` isn't part of `yjs`'s public API surface). */
function freshClientId(): number {
  return Math.floor(Math.random() * 2 ** 32);
}

export interface RestoreDocumentVersionInput {
  orgId: string;
  projectId: string;
  documentId: string;
  versionNo: number;
  restoringUserId: string;
}

export class VersionNotFoundError extends Error {}
export class VersionHasNoSnapshotError extends Error {}

export async function restoreDocumentVersion(pool: Pool, collab: CollabDocuments, input: RestoreDocumentVersionInput): Promise<DocumentVersionRecord> {
  const { orgId, projectId, documentId, versionNo, restoringUserId } = input;

  const targetVersion = await withTenantTx(pool, orgId, async (tx) => {
    const [row] = await tx.select().from(schema.documentVersions).where(and(eq(schema.documentVersions.documentId, documentId), eq(schema.documentVersions.versionNo, versionNo)));
    return row ?? null;
  });
  if (!targetVersion) throw new VersionNotFoundError(`version ${versionNo} not found for document ${documentId}`);
  if (!targetVersion.yjsState) throw new VersionHasNoSnapshotError(`version ${versionNo} has no captured Y.Doc snapshot to restore from`);

  // The full history (every struct/delete this document has ever recorded, tombstones included thanks to
  // `gc: false` everywhere) is what `Y.createDocFromSnapshot` needs to reconstruct the target version's
  // exact content — never the target version's own `renderedMarkdown` (that would be a wholesale
  // re-parse, losing per-field precision `projectDoc` already gives for free).
  const { ydoc: historicalDoc } = await reconstructLiveYDoc(pool, orgId, documentId);
  const snapshot = Y.decodeSnapshot(targetVersion.yjsState);
  const restoredDoc = Y.createDocFromSnapshot(historicalDoc, snapshot);
  const restoredProjection = projectDoc(restoredDoc);

  await collab.open({ orgId, projectId, documentId }, async (document) => {
    const clientId = freshClientId();

    // Compute the update against a scratch clone of the live document's *current* state — never the
    // live document itself — so nothing here can broadcast anything yet (WO-218's own module doc
    // comment explains why this has to be a clone).
    const scratch = createDocumentYDoc();
    Y.applyUpdate(scratch, (await document.read()).state);
    scratch.clientID = clientId;
    const update = captureUpdate(scratch, () => applyProjection(scratch, restoredProjection, 'system:restore'));
    scratch.destroy();

    if (update) await document.write({ update, clientId, author: { kind: 'user', userId: restoringUserId } });
  });

  const version = await captureDocumentVersion(pool, orgId, { documentId, reason: 'restore', createdBy: restoringUserId });
  if (!version) throw new Error(`restore of document ${documentId} unexpectedly produced no live collab history to capture`);
  return version;
}

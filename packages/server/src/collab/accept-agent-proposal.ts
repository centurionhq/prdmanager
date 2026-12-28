/**
 * Accepting an `agent_proposals` row (SDD-009 §Diseño: "Aceptar (editor+): re-resuelve las anclas y
 * re-valida campos; si el texto ya no coincide, la propuesta pasa a stale ... Si coincide, aplica todo en
 * una transacción de servidor de SDD-008 con actor {agent_id: 'agent:deepseek', on_behalf_of: <quien
 * acepta>, requested_by: <quien pidió>, proposal_id}, crea versión agent_accept y audita"; WO-174).
 *
 * The write itself is `./apply-agent-update.ts`'s agent-attributed server transaction (see its module doc
 * comment) — what is specific to accepting is *what* gets applied: each edit's replacement text at its
 * anchor's *current* resolved position (never the original, possibly-now-stale, character offsets — the
 * whole reason `propose_edit`, WO-173, anchored with `Y.RelativePosition` in the first place) plus any
 * `fields.set`/`fields.unset`, rather than a version snapshot's full projection.
 *
 * Staleness (SDD-009): re-resolves every edit's anchor against the *live* document right before applying —
 * if any anchor no longer resolves, or resolves to text that no longer matches `expectedText` exactly (a
 * concurrent edit touched it since the proposal was created), the whole proposal is rejected as `stale`
 * and nothing is applied — never a partial application of only the edits that still happen to match.
 * Frontmatter forbidden-field checks are re-run too, against the document's *current* fields, for the same
 * reason (a field could have become lifecycle-managed since the proposal was created).
 *
 * WO-228 (security review #3, HIGH): the document's own forced-read-only freeze (archived, or `origin:
 * 'generated'` — the exact same `isDocumentForcedReadOnly` predicate `authorizeCollabDocument` uses for
 * human live editing, and `propose_edit`, WO-228, uses at creation time) is re-checked here too, at both
 * points `findStaleReason` runs — a document that became archived/generated *after* the proposal was
 * created but before it's accepted is treated exactly like a stale proposal: marked stale, never applied.
 *
 * Applied in descending start-offset order within the scratch transaction so an earlier (in the array,
 * later in the text) edit's delete+insert never shifts the still-to-be-applied absolute offsets of an
 * edit earlier in the text — resolving every anchor's absolute position *before* mutating anything, then
 * applying back-to-front, is what makes this safe without needing to re-resolve between each edit.
 */
import { eq } from 'drizzle-orm';
import * as Y from 'yjs';
import type { Hocuspocus } from '@hocuspocus/server';
import type { Pool } from 'pg';
import {
  BODY_ROOT,
  FRONTMATTER_ROOT,
  resolveCommentAnchor,
  type EncodedCommentAnchor,
  type FrontmatterValue,
} from '@prdm/collab';
import { forbiddenFieldInjectionIssues, type FieldValue } from '@prdm/core';
import { createTenantDb, schema, withTenantTx, type AgentProposalRecord, type DocumentVersionRecord } from '@prdm/db';
import type { ResolvedProposalEdit } from '../agent/tools/propose-edit.js';
import { applyAgentUpdate } from './apply-agent-update.js';
import { isDocumentForcedReadOnly, type ForcedReadOnlyDocumentFields } from './authorize-document.js';
import { reconstructLiveYDoc } from './reconstruct-ydoc.js';
import { captureDocumentVersion } from './versions.js';

export class ProposalNotFoundError extends Error {}
export class ProposalNotPendingError extends Error {}

export type AcceptAgentProposalResult = { status: 'accepted'; version: DocumentVersionRecord | null } | { status: 'stale' };

export interface AcceptAgentProposalInput {
  orgId: string;
  projectId: string;
  documentId: string;
  proposalId: string;
  acceptingUserId: string;
}

function toAnchor(startBase64: string, endBase64: string): EncodedCommentAnchor {
  return { start: Buffer.from(startBase64, 'base64'), end: Buffer.from(endBase64, 'base64') };
}

/** WO-228: fetches just the two fields `isDocumentForcedReadOnly` needs, straight from the committed
 * `documents` row (never derived from the Y.Doc — `origin`/`workflow_state` live in Postgres, not in the
 * collaborative document itself) — `null` if the document row can't be found (an edge case outside this
 * WO's scope; callers treat that the same as "not forced read-only" and let the rest of staleness
 * validation run as before). Called twice, same as every other part of `findStaleReason`. */
async function loadDocumentReadOnlyFlags(pool: Pool, orgId: string, documentId: string): Promise<ForcedReadOnlyDocumentFields | null> {
  return withTenantTx(pool, orgId, async (tx) => {
    const [row] = await tx.select({ origin: schema.documents.origin, workflowState: schema.documents.workflowState }).from(schema.documents).where(eq(schema.documents.id, documentId));
    return row ?? null;
  });
}

/** `null` (never throws) when re-validation finds nothing wrong — the one shared check between the
 * "should we mark stale" decision and the final safety net right before writing. */
function findStaleReason(
  edits: readonly ResolvedProposalEdit[],
  currentFields: Record<string, FrontmatterValue>,
  proposal: AgentProposalRecord,
  liveDoc: Y.Doc,
  documentFlags: ForcedReadOnlyDocumentFields | null,
): string | null {
  if (documentFlags && isDocumentForcedReadOnly(documentFlags)) {
    return 'the document is now archived or generated and can no longer accept agent proposals';
  }

  for (const edit of edits) {
    const { quotedText } = resolveCommentAnchor(liveDoc, toAnchor(edit.anchorStart, edit.anchorEnd));
    if (quotedText !== edit.expectedText) return `anchor for ${JSON.stringify(edit.expectedText)} no longer matches the current document`;
  }

  if (proposal.fieldsSet || proposal.fieldsUnset) {
    const rendered: Record<string, FieldValue> = { ...(currentFields as Record<string, FieldValue>) };
    // WO-537 (SDD-050): a field's value may be a list (`tags`, `implements`, ...), not only a string.
    for (const [key, value] of Object.entries((proposal.fieldsSet as Record<string, FieldValue> | null) ?? {})) rendered[key] = value;
    for (const key of (proposal.fieldsUnset as string[] | null) ?? []) delete rendered[key];
    const issues = forbiddenFieldInjectionIssues(rendered, currentFields as Record<string, FieldValue>);
    if (issues.length > 0) return issues.map((issue) => issue.message).join('; ');
  }

  return null;
}

export async function acceptAgentProposal(pool: Pool, hocuspocus: Hocuspocus, input: AcceptAgentProposalInput): Promise<AcceptAgentProposalResult> {
  const { orgId, projectId, documentId, proposalId, acceptingUserId } = input;
  const tenantDb = createTenantDb(pool).forOrg(orgId);

  const proposal = await tenantDb.agent.proposals.findById(proposalId);
  if (!proposal || proposal.documentId !== documentId) throw new ProposalNotFoundError();
  if (proposal.status !== 'pending') throw new ProposalNotPendingError();

  const edits = proposal.edits as ResolvedProposalEdit[];
  const { ydoc: liveDocSnapshot } = await reconstructLiveYDoc(pool, orgId, documentId);
  const currentFields: Record<string, FrontmatterValue> = {};
  liveDocSnapshot.getMap<FrontmatterValue>(FRONTMATTER_ROOT).forEach((value, key) => {
    currentFields[key] = value;
  });

  const documentFlags = await loadDocumentReadOnlyFlags(pool, orgId, documentId);
  if (findStaleReason(edits, currentFields, proposal, liveDocSnapshot, documentFlags) !== null) {
    await tenantDb.agent.proposals.markStale(proposalId);
    return { status: 'stale' };
  }

  // Atomic claim (WO-174, concurrency hardening): flips pending -> accepted right here, before any Y.Doc
  // mutation, so two simultaneous accept requests for the same proposal (e.g. a UI double-click) can never
  // both reach the write below — `markAccepted`'s own `WHERE status = 'pending'` guard means only one of
  // them gets a non-null row back; the loser throws immediately without ever touching the document.
  const claimed = await tenantDb.agent.proposals.markAccepted(proposalId, acceptingUserId);
  if (!claimed) throw new ProposalNotPendingError();

  const applied = await applyAgentUpdate(pool, hocuspocus, {
    orgId,
    projectId,
    documentId,
    onBehalfOf: acceptingUserId,
    prepare: async (scratch) => {
      // Last-instant re-check against the scratch clone of the *actual* live document (rather than the
      // slightly-earlier `liveDocSnapshot` reconstruction above) — closes the narrow window between that
      // reconstruction and opening the direct connection.
      const lastInstantFields: Record<string, FrontmatterValue> = {};
      scratch.getMap<FrontmatterValue>(FRONTMATTER_ROOT).forEach((value, key) => {
        lastInstantFields[key] = value;
      });
      const lastInstantDocumentFlags = await loadDocumentReadOnlyFlags(pool, orgId, documentId);
      const staleReason = findStaleReason(edits, lastInstantFields, proposal, scratch, lastInstantDocumentFlags);
      if (staleReason !== null) {
        // Already claimed above — revert rather than markStale (which would no-op: status is no longer
        // 'pending'). Safe unconditionally: this call is only ever reached by whichever request just won
        // the claim above, so nothing else can be concurrently deciding this same proposal's fate.
        await tenantDb.agent.proposals.forceStale(proposalId);
        return null;
      }

      const resolvedRanges = edits.map((edit) => {
        const relStart = Y.decodeRelativePosition(toAnchor(edit.anchorStart, edit.anchorEnd).start);
        const relEnd = Y.decodeRelativePosition(toAnchor(edit.anchorStart, edit.anchorEnd).end);
        const absStart = Y.createAbsolutePositionFromRelativePosition(relStart, scratch);
        const absEnd = Y.createAbsolutePositionFromRelativePosition(relEnd, scratch);
        if (!absStart || !absEnd) throw new Error('anchor unexpectedly failed to resolve after passing staleness checks');
        return { edit, from: absStart.index, to: absEnd.index };
      });
      // Back-to-front: an edit's delete+insert only ever shifts offsets *after* it, never before.
      resolvedRanges.sort((a, b) => b.from - a.from);

      return (doc) => {
        const body = doc.getText(BODY_ROOT);
        for (const { edit, from, to } of resolvedRanges) {
          body.delete(from, to - from);
          body.insert(from, edit.replacement);
        }
        if (proposal.fieldsSet || proposal.fieldsUnset) {
          const fm = doc.getMap<FrontmatterValue>(FRONTMATTER_ROOT);
          for (const [key, value] of Object.entries((proposal.fieldsSet as Record<string, FrontmatterValue> | null) ?? {})) fm.set(key, value);
          for (const key of (proposal.fieldsUnset as string[] | null) ?? []) fm.delete(key);
        }
      };
    },
  });
  if (!applied) return { status: 'stale' };

  const version = await captureDocumentVersion(pool, orgId, { documentId, reason: 'agent_accept', createdBy: acceptingUserId });

  return { status: 'accepted', version };
}

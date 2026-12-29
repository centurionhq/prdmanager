/**
 * Shared publish logic (SDD-020 "Autoria remota de documentos por MCP", WO-420): extracted from
 * `../api/documents-publish.ts`'s `POST .../documents/:docId/publish` route so the exact same
 * validate-then-write sequence is reachable from both the session-authenticated REST route and the new
 * remote MCP `publish_document` tool (`tools-remote-authoring.ts`).
 *
 * Deliberately does no audit logging, permission checking, or existence/workflow-state lookup of its
 * own — those stay in each caller (they need the document row anyway, to build their own 404/409
 * messages), and are passed in here as `existing`/`latestVersion` so this function never has to guess
 * which repository the caller is using.
 */
import type { ExpectedPins } from '@prdm/db';
import { generateWorkOrders, parseDocument, sha256, type DraftKind, type GrandfatheredDoc, type ProjectEngine, type ScanResult } from '@prdm/core';
import type { DocumentRecord, DocumentVersionRecord, PinnedDesign } from '@prdm/db';
import { ConflictError } from '../errors.js';
import { validateForPublish } from './publish-validation.js';

export { publishedStatus } from './publish-validation.js';
import type { PgProjectEngine } from '../engine/pg-project-engine.js';

export function isBlueprintKind(kind: string): kind is 'SDD' | 'ADR' {
  return kind === 'SDD' || kind === 'ADR';
}

export interface WorkOrderGenerationResult {
  generated: boolean;
  created: number;
  error?: string;
}

/** WO-138: idempotent (safe to call repeatedly — `generateWorkOrders` itself skips tasks already
 * generated, keyed by `source_task`) and never throws — a failure is reported, never propagated, so a
 * caller (publish, or the manual retry route) can always still respond successfully about the document
 * itself. */
export async function generateWorkOrdersFor(engine: ProjectEngine, docId: string): Promise<WorkOrderGenerationResult> {
  try {
    const result = await generateWorkOrders(engine, docId);
    return { generated: true, created: result.created.length };
  } catch (err) {
    return { generated: false, created: 0, error: err instanceof Error ? err.message : String(err) };
  }
}

export interface PublishDocumentVersionInput {
  docId: string;
  sourcePath: string;
  kind: DraftKind;
  latestVersion: DocumentVersionRecord;
  expectedVersionId: string;
  expectedContentHash: string;
  publishedBy: string;
  grandfathered: readonly GrandfatheredDoc[];
  /** The designs a person was shown, when they confirmed on a list of them. */
  expectedDesigns?: ExpectedPins;
}

export interface PublishDocumentVersionResult {
  document: DocumentRecord;
  workOrders?: WorkOrderGenerationResult;
  /** The designs the publication approved (SDD-168 D2); absent when the document has none. */
  designs?: PinnedDesign[];
  /** Sha256 of the final rendered/published content — callers use this for audit logging instead of
   * re-hashing `document.publishedRaw` themselves (which is typed nullable at the DB-record level even
   * though it is always set immediately after a successful publish). */
  contentHash: string;
}

/**
 * The request must send `{versionId, contentHash}` matching the document's actual latest version —
 * checked here (a 409) and again inside `PgProjectEngine.publishDocument` itself under the per-project
 * advisory lock (a narrow data-integrity guard against a concurrent publish racing this one).
 * `@prdm/core`'s `validateDocument` then runs in `'publish'` mode (blocking: every link must resolve,
 * unlike `'edit'` mode's warnings) against the project's currently published documents (`engine.scan()`).
 *
 * Publishing an SDD/ADR also runs `generateWorkOrdersFor` (WO-138) — a failure there is deliberately
 * *not* a publish failure, since the document is already durably published by that point.
 */
export async function publishDocumentVersion(engine: PgProjectEngine, scan: ScanResult, input: PublishDocumentVersionInput): Promise<PublishDocumentVersionResult> {
  if (input.latestVersion.id !== input.expectedVersionId || input.latestVersion.contentHash !== input.expectedContentHash) {
    throw new ConflictError(`${input.docId} has a newer version than the one being published; reload and try again`);
  }

  const validation = validateForPublish(scan, {
    docId: input.docId,
    sourcePath: input.sourcePath,
    kind: input.kind,
    renderedMarkdown: input.latestVersion.renderedMarkdown,
    contentHash: input.expectedContentHash,
    grandfathered: input.grandfathered,
  });
  if (!validation.parsed) throw new ConflictError(`cannot publish ${input.docId}: content is not valid (${validation.error})`);
  const { outcome } = validation;
  const errors = outcome.issues.filter((i) => i.severity === 'error');
  if (errors.length > 0) throw new ConflictError(`cannot publish ${input.docId}: ${errors.map((e) => e.message).join('; ')}`);

  const finalParsed = parseDocument(outcome.rendered, input.sourcePath);
  if (!finalParsed?.ok) throw new ConflictError(`cannot publish ${input.docId}: rendered content is invalid (${finalParsed ? finalParsed.error : 'no frontmatter'})`);

  const { designPins, ...updated } = await engine.publishDocument(input.docId, {
    expectedVersionId: input.latestVersion.id,
    renderedMarkdown: outcome.rendered,
    frontmatter: finalParsed.doc.frontmatter as unknown as Record<string, unknown>,
    publishedBy: input.publishedBy,
    expectedDesigns: input.expectedDesigns,
  });

  const workOrders = isBlueprintKind(updated.kind) ? await generateWorkOrdersFor(engine, input.docId) : undefined;

  return { document: updated, workOrders, ...(designPins.length > 0 && { designs: designPins }), contentHash: sha256(outcome.rendered) };
}

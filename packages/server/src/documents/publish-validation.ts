/**
 * The exact validation publishing runs, shared with Construir's `check_requirements` (SDD-140, WO-904) so
 * what it reports as missing is what publishing would refuse.
 */
import { parseDocument, validateDocument, type DraftKind, type FieldValue, type GrandfatheredDoc, type ScanResult } from '@prdm/core';

/** SDD-007 "status approved/active": a Feature is approved on publish -- a Business Case included, since it
 * is label `Feature` too (SDD-022; without it a published BC keeps the `draft` it was created with and never
 * counts as an initiative) -- a Blueprint/Artifact is active;
 * Feedback (human-authored via WO-136, unlike MCP-generated feedback) has no server-managed status of
 * its own and simply keeps whatever it already had. */
export function publishedStatus(kind: DraftKind, current: FieldValue | undefined): FieldValue {
  if (kind === 'MRD' || kind === 'PRD' || kind === 'FR' || kind === 'BC') return 'approved';
  if (kind === 'SDD' || kind === 'ADR' || kind === 'ART') return 'active';
  return current ?? 'new';
}

export interface PublishValidationInput {
  docId: string;
  sourcePath: string;
  kind: DraftKind;
  renderedMarkdown: string;
  contentHash: string;
  grandfathered: readonly GrandfatheredDoc[];
}

export function validateForPublish(scan: ScanResult, input: PublishValidationInput) {
  const parsedDoc = parseDocument(input.renderedMarkdown, input.sourcePath);
  if (!parsedDoc?.ok) return { parsed: false as const, error: parsedDoc ? parsedDoc.error : 'no frontmatter' };

  const { id: _id, type: _type, title: _title, ...restFields } = parsedDoc.doc.frontmatter as unknown as Record<string, FieldValue>;
  const fields: Record<string, FieldValue> = { ...restFields, status: publishedStatus(input.kind, restFields.status) };

  const outcome = validateDocument(
    { kind: input.kind, title: parsedDoc.doc.node.title, fields, body: parsedDoc.doc.node.body, id: input.docId, mode: 'publish', baseHash: input.contentHash, currentRawHash: input.contentHash },
    { scan, grandfathered: input.grandfathered },
  );
  return { parsed: true as const, outcome };
}

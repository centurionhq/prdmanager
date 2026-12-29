/** What makes a `create_draft` card legitimate, checked at proposal and again at confirmation. */
import type { ConstruirDocumentKind, ConstruirDraftLinks } from '@prdm/contracts';
import type { FieldValue, ParsedDoc } from '@prdm/core';
import { AgentToolError } from '../tools/context.js';
import { scanProject, type ProjectScope } from './initiatives.js';

export interface DraftRequest extends ConstruirDraftLinks {
  documentKind: ConstruirDocumentKind;
}

const LINKS = ['initiativeId', 'prdId', 'passageException', 'architects', 'impactsPaths', 'justifiedBy', 'providesContextFor'] as const;

/** The only links each kind takes. */
const ALLOWED: Readonly<Record<ConstruirDocumentKind, readonly (typeof LINKS)[number][]>> = {
  BC: [],
  PRD: ['initiativeId'],
  MRD: ['justifiedBy'],
  FR: ['initiativeId', 'prdId', 'passageException'],
  SDD: ['architects', 'impactsPaths'],
  ADR: ['architects', 'impactsPaths'],
  ART: ['providesContextFor'],
};

const PASSAGE_EXCEPTION_HEADING = '## Excepción de pasaje';

function refuseUnexpected(draft: DraftRequest): void {
  const extra = LINKS.filter((link) => draft[link] !== undefined && !ALLOWED[draft.documentKind].includes(link));
  if (draft.prdId && draft.passageException) extra.push('passageException');
  if (extra.length > 0) throw new AgentToolError('unexpected_field', `${draft.documentKind} does not take ${[...new Set(extra)].join(', ')} here`);
}

function isApproved(doc: ParsedDoc): boolean {
  return doc.node.status === 'approved' || doc.node.status === 'closed';
}

function approvedOf(docs: readonly ParsedDoc[], ...kinds: string[]): ParsedDoc[] {
  return docs.filter((doc) => kinds.includes(doc.frontmatter.type) && isApproved(doc));
}

function named(docs: readonly ParsedDoc[]): string {
  return docs.map((doc) => `${doc.node.id} (${doc.node.title})`).join(', ') || 'none';
}

function requireAmong(ids: readonly string[], candidates: readonly ParsedDoc[], code: string, what: string): void {
  if (ids.every((id) => candidates.some((doc) => doc.node.id === id))) return;
  throw new AgentToolError(code, `${what}: ${named(candidates)}`);
}

function requireInitiative(draft: DraftRequest, docs: readonly ParsedDoc[]): void {
  const approved = approvedOf(docs, 'BC');
  if (approved.length === 0) {
    throw new AgentToolError('no_approved_initiative', `there is no approved BC, so no ${draft.documentKind} can be created yet: tell the person and offer to draft the BC`);
  }
  requireAmong([draft.initiativeId ?? ''], approved, 'initiative_not_approved', `a ${draft.documentKind} needs the initiativeId of an approved BC`);
}

function requireFeatureRequestPrd(draft: DraftRequest, docs: readonly ParsedDoc[]): void {
  if (draft.passageException) return;
  const approved = approvedOf(docs, 'PRD');
  if (!draft.prdId) throw new AgentToolError('prd_required', `a FR needs the prdId of an approved PRD (${named(approved)}), or passageException when it is one small change`);
  requireAmong([draft.prdId], approved, 'prd_not_approved', 'prdId must be an approved PRD');
}

function requireBlueprintLinks(draft: DraftRequest, docs: readonly ParsedDoc[]): void {
  const approved = approvedOf(docs, 'PRD', 'FR');
  if (!draft.architects) throw new AgentToolError('architects_required', `a ${draft.documentKind} needs architects, the PRD/FR it designs: ${named(approved)}`);
  requireAmong(draft.architects, approved, 'feature_not_approved', 'architects must be approved PRD/FR');
  if (!draft.impactsPaths) throw new AgentToolError('impacts_paths_required', `a ${draft.documentKind} needs impactsPaths, the code it governs: ask the person`);
}

/** A discarded or repeated feedback justifies nothing. */
function requireEvidence(ids: readonly string[], docs: readonly ParsedDoc[]): void {
  const evidence = docs.filter((doc) => ['FB', 'ART'].includes(doc.frontmatter.type) && !['dismissed', 'duplicate'].includes(String(doc.node.status)));
  requireAmong(ids, evidence, 'evidence_not_found', 'justifiedBy must be feedback or artifacts that exist (see search_evidence)');
}

export async function assertDraftAllowed(scope: ProjectScope, draft: DraftRequest, hasDocument: boolean): Promise<void> {
  if (hasDocument) throw new AgentToolError('document_exists', 'this conversation already has a document; edit that one');
  refuseUnexpected(draft);
  const kind = draft.documentKind;
  if (kind === 'BC' || (kind === 'MRD' && !draft.justifiedBy) || (kind === 'ART' && !draft.providesContextFor)) return;

  const docs = await scanProject(scope);
  if (kind === 'PRD' || kind === 'FR') requireInitiative(draft, docs);
  if (kind === 'FR') requireFeatureRequestPrd(draft, docs);
  if (kind === 'SDD' || kind === 'ADR') requireBlueprintLinks(draft, docs);
  if (draft.justifiedBy) requireEvidence(draft.justifiedBy, docs);
  if (draft.providesContextFor) requireAmong(draft.providesContextFor, approvedOf(docs, 'MRD', 'BC', 'PRD', 'FR'), 'feature_not_approved', 'providesContextFor must be approved documents');
}

/** What the confirmed card writes into the new draft. */
export function draftContent(draft: DraftRequest): { fields: Record<string, FieldValue>; appendix?: string } {
  const justifiedBy = [...(draft.justifiedBy ?? []), ...[draft.initiativeId, draft.prdId].filter((id): id is string => Boolean(id))];
  const fields: Record<string, FieldValue> = {
    ...(justifiedBy.length > 0 ? { justified_by: justifiedBy } : {}),
    ...(draft.architects ? { architects: draft.architects } : {}),
    ...(draft.impactsPaths ? { impacts_paths: draft.impactsPaths } : {}),
    ...(draft.providesContextFor ? { provides_context_for: draft.providesContextFor } : {}),
  };
  // One line, so the reason cannot open sections of its own.
  const reason = draft.passageException?.replace(/\s+/g, ' ');
  return { fields, ...(reason ? { appendix: `${PASSAGE_EXCEPTION_HEADING}\n\n${reason}` } : {}) };
}

/** What makes a `create_draft` card legitimate, checked at proposal and again at confirmation. */
import type { ConstruirDocumentKind } from '@prdm/contracts';
import { AgentToolError } from '../tools/context.js';
import { listApprovedInitiatives, type ProjectScope } from './initiatives.js';

export interface DraftRequest {
  documentKind: ConstruirDocumentKind;
  initiativeId?: string;
}

export async function assertDraftAllowed(scope: ProjectScope, draft: DraftRequest, hasDocument: boolean): Promise<void> {
  if (hasDocument) throw new AgentToolError('document_exists', 'this conversation already has a document; edit that one');
  if (draft.documentKind === 'BC') {
    if (draft.initiativeId) throw new AgentToolError('unexpected_initiative', 'a BC does not hang from another initiative');
    return;
  }
  const approved = await listApprovedInitiatives(scope);
  if (approved.length === 0) throw new AgentToolError('no_approved_initiative', 'there is no approved BC, so no PRD can be created yet: tell the person and offer to draft the BC');
  if (!draft.initiativeId || !approved.some((initiative) => initiative.id === draft.initiativeId)) {
    throw new AgentToolError('initiative_not_approved', `a PRD needs the initiativeId of an approved BC: ${approved.map((initiative) => `${initiative.id} (${initiative.title})`).join(', ')}`);
  }
}

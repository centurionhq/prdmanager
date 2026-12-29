/**
 * The person's click on a card of their own content (SDD-154, PRD-046 R15.5): saving it, which leaves it
 * pending, or an admin's approval or rejection of the version the card showed.
 */
import { can, type ConstruirCard, type ConstruirCardAnswer, type ReviewContentCard, type SaveContentCard } from '@prdm/contracts';
import { userAgentOf } from '../../api/projects.js';
import { saveUserContent } from '../../catalog/save-content.js';
import { saveDesignAsTemplate } from '../../catalog/template-from-design.js';
import { ConflictError, ForbiddenError } from '../../errors.js';
import { safeErrorFields } from '../safe-error.js';
import type { CardCreation, ConfirmContext } from './card-confirm.js';

export type ContentCard = SaveContentCard | ReviewContentCard;

export const isContentCard = (card: ConstruirCard): card is ContentCard => card.kind === 'confirm' && (card.action === 'save_user_content' || card.action === 'review_user_content');

type Answer = Extract<ConstruirCardAnswer, { kind: 'confirm' }>;

async function audit({ access, req }: ConfirmContext, action: string, target: string, metadata: Record<string, unknown>): Promise<void> {
  await access.tenantDb.auditLog
    .record({ projectId: access.project.id, actorType: 'user', actorId: access.userId, action, target, metadata: { ...metadata, via: 'construir' }, ip: req.ip, userAgent: userAgentOf(req) })
    .catch((error: unknown) => req.log.warn({ step: 'audit', ...safeErrorFields(error) }, 'a step after confirming a card failed'));
}

async function save(context: ConfirmContext, card: SaveContentCard, when: string): ReturnType<CardCreation> {
  const { access, conversation } = context;
  const saved = await (async () => {
    if (card.designId) {
      const design = await access.tenantDb.designs.findById(card.designId);
      if (!design || design.projectId !== access.project.id || design.conversationId !== conversation.id) throw new ConflictError('that design is no longer part of this conversation');
      return saveDesignAsTemplate(access.tenantDb, design, access.userId, { name: card.title, when });
    }
    const files = [];
    for (const id of card.attachmentIds) {
      const file = await access.tenantDb.attachments.read(id);
      if (!file || file.conversationId !== conversation.id || file.extractedText === null) throw new ConflictError('one of those files is no longer attached to this conversation');
      files.push({ path: file.name, content: file.extractedText });
    }
    return saveUserContent(access.tenantDb, access.project.id, access.userId, { type: card.contentType, name: card.title, when, kinds: card.kinds, files });
  })();
  return async () => {
    await audit(context, 'catalog.submitted', saved.id, { type: saved.type, version: saved.version });
    return { userMessage: `Confirmé: quedó pendiente de aprobación ${saved.id}.` };
  };
}

async function review(context: ConfirmContext, card: ReviewContentCard, answer: Answer): ReturnType<CardCreation> {
  const { access } = context;
  const status = answer.confirmed ? 'approved' : 'rejected';
  const reviewed = await access.tenantDb.userContent.review(access.project.id, card.contentId, {
    version: card.version,
    status,
    reviewedBy: access.userId,
    reason: answer.confirmed ? null : answer.reason?.trim() || null,
  });
  if (!reviewed) throw new ConflictError('Cambió o ya se revisó: pedime de nuevo la revisión.');
  return async () => {
    await audit(context, `catalog.${status}`, card.contentId, { version: card.version });
    return { userMessage: answer.confirmed ? 'Confirmé: quedó aprobada.' : 'Confirmé: quedó rechazada.' };
  };
}

export async function resolveContentCard(context: ConfirmContext, card: ContentCard, answer: Answer): Promise<CardCreation> {
  if (!can(context.access.subject, card.action === 'review_user_content' ? 'manage_project_settings' : 'edit_document')) throw new ForbiddenError();
  if (card.action === 'review_user_content') return () => review(context, card, answer);
  if (!answer.confirmed) return async () => async () => ({ userMessage: 'No, no lo crees.' });
  return () => save(context, card, answer.when?.trim() || card.when);
}

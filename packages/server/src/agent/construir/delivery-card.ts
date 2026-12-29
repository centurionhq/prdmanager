/**
 * The person's click on a card that hands designs to whoever builds (SDD-168; canvas
 * `Construir-Entrega*.dc.html`), with their own permissions. What the card showed is what is done: if a
 * design or the document changed since, it is refused and asked for again.
 */
import { can, type ApproveDesignsCard, type ConstruirCard, type ConstruirCardAnswer, type LinkDesignCard, type PublishDocumentCard, type UnlinkDesignCard } from '@prdm/contracts';
import { userAgentOf } from '../../api/projects.js';
import { approveDesigns, publicationPreview, type ApprovalScope } from '../../design/approval.js';
import type { DesignSystemCatalog } from '../../design/system-catalog.js';
import { publishForPerson } from '../../documents/publish-request.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../../errors.js';
import { safeErrorFields } from '../safe-error.js';
import type { CardCreation, ConfirmContext } from './card-confirm.js';

export type DeliveryCard = Extract<ConstruirCard, { action: 'link_design' | 'unlink_design' | 'publish_document' | 'approve_designs' | 'approval_denied' }>;

const ACTIONS: ReadonlySet<string> = new Set(['link_design', 'unlink_design', 'publish_document', 'approve_designs', 'approval_denied']);
export const isDeliveryCard = (card: ConstruirCard): card is DeliveryCard => card.kind === 'confirm' && ACTIONS.has(card.action);

type Answer = Extract<ConstruirCardAnswer, { kind: 'confirm' }>;

const CHANGED = 'Los diseños cambiaron desde que se armó la tarjeta: pedilo de nuevo.';

const said = (userMessage: string): CardCreation => async () => async () => ({ userMessage });

async function audit({ access, req }: ConfirmContext, action: string, target: string, metadata: Record<string, unknown>): Promise<void> {
  await access.tenantDb.auditLog
    .record({ projectId: access.project.id, actorType: 'user', actorId: access.userId, action, target, metadata: { ...metadata, via: 'construir' }, ip: req.ip, userAgent: userAgentOf(req) })
    .catch((error: unknown) => req.log.warn({ step: 'audit', ...safeErrorFields(error) }, 'a step after confirming a card failed'));
}

async function documentOf({ access }: ConfirmContext, docId: string) {
  const found = await access.documents.findByDocId(docId);
  if (!found) throw new NotFoundError();
  return found;
}

async function setLink(context: ConfirmContext, card: LinkDesignCard | UnlinkDesignCard): ReturnType<CardCreation> {
  const { access, conversation } = context;
  const design = await access.tenantDb.designs.findById(card.designId);
  if (!design || design.projectId !== access.project.id || design.conversationId !== conversation.id) throw new ConflictError('that design is no longer part of this conversation');
  const linking = card.action === 'link_design';
  const { document } = await documentOf(context, card.docId);
  await access.tenantDb.designs.setDocument(design.id, linking ? document.id : null, linking ? (card.sectionAnchor ?? null) : null);
  return async () => {
    await audit(context, linking ? 'design.document_linked' : 'design.document_unlinked', design.id, { docId: card.docId });
    return { userMessage: linking ? `Confirmé: se asoció el diseño ${design.id}.` : `Confirmé: se desasoció el diseño ${design.id}.` };
  };
}

/** Whether what the card listed is still what would be fixed. */
async function assertUnchanged(scope: ApprovalScope, documentId: string, listed: readonly { designId: string; revision: number }[], all: boolean): Promise<void> {
  const now = (await publicationPreview(scope, documentId)).designs;
  const same = listed.every(({ designId, revision }) => now.some((design) => design.designId === designId && design.revision === revision));
  if (!same || (all && now.length !== listed.length)) throw new ConflictError(CHANGED);
}

const scopeOf = ({ access }: ConfirmContext, catalog: DesignSystemCatalog): ApprovalScope => ({ repos: access.tenantDb, catalog, projectId: access.project.id });

async function publish(context: ConfirmContext, catalog: DesignSystemCatalog, card: PublishDocumentCard): ReturnType<CardCreation> {
  const { access, req } = context;
  const found = await documentOf(context, card.docId);
  const { latestVersion } = found;
  let { document } = found;
  if (!latestVersion || latestVersion.id !== card.versionId || latestVersion.contentHash !== card.contentHash) throw new ConflictError(`${card.docId} cambió desde que se armó la tarjeta: pedí publicar de nuevo.`);
  await assertUnchanged(scopeOf(context, catalog), document.id, card.designs, true);
  if (document.workflowState === 'draft') document = (await access.documents.requestReview(card.docId)) ?? document;
  if (document.workflowState !== 'in_review') throw new ConflictError(`${card.docId} is not in_review (currently ${document.workflowState})`);
  const { designs = [] } = await publishForPerson({
    pool: context.pool,
    neo4j: context.neo4j,
    designSystems: catalog,
    orgId: access.org.id,
    project: access.project,
    document,
    latestVersion,
    expectedVersionId: card.versionId,
    expectedContentHash: card.contentHash,
    userId: access.userId,
    ip: req.ip,
    userAgent: userAgentOf(req),
  });
  const fixed = designs.filter((design) => design.revision !== null).length;
  return async () => ({ userMessage: `Confirmé: se publicó ${card.docId} versión ${latestVersion.versionNo} con ${fixed} ${fixed === 1 ? 'diseño fijado' : 'diseños fijados'}.` });
}

async function approve(context: ConfirmContext, catalog: DesignSystemCatalog, card: ApproveDesignsCard): ReturnType<CardCreation> {
  const { access } = context;
  const scope = scopeOf(context, catalog);
  const { document } = await documentOf(context, card.docId);
  await assertUnchanged(scope, document.id, card.designs, false);
  let version = 0;
  for (const { designId } of card.designs) {
    const approved = await approveDesigns(scope, { docId: card.docId, designId, pinnedBy: access.userId });
    version = approved.documentVersionNo;
  }
  return async () => {
    for (const { designId, revision } of card.designs) await audit(context, 'design.version_approved', designId, { docId: card.docId, revision });
    const [first] = card.designs;
    const what = card.designs.length === 1 ? `la versión ${first!.revision}` : `${card.designs.length} versiones`;
    return { userMessage: `Confirmé: se aprobó ${what} sobre ${card.docId} versión ${version}.` };
  };
}

const DECLINED: Readonly<Record<Exclude<DeliveryCard['action'], 'approval_denied'>, string>> = {
  link_design: 'No, no lo asocies.',
  unlink_design: 'No, dejalo asociado.',
  publish_document: 'No, todavía no lo publiques.',
  approve_designs: 'No, todavía no apruebes.',
};

export async function resolveDeliveryCard(context: ConfirmContext, catalog: DesignSystemCatalog, card: DeliveryCard, answer: Answer): Promise<CardCreation> {
  // It only says why there is no button.
  if (card.action === 'approval_denied') throw new ForbiddenError();
  const linking = card.action === 'link_design' || card.action === 'unlink_design';
  if (!can(context.access.subject, linking ? 'edit_document' : 'publish')) throw new ForbiddenError();
  if (!answer.confirmed) {
    if (card.action === 'link_design' && answer.otherSection) return said('Quiero elegir otra sección.');
    if (card.action === 'publish_document' && card.designs.some((design) => design.generating)) return said('Prefiero esperar a que termine la generación.');
    return said(DECLINED[card.action]);
  }
  return async () => {
    if (card.action === 'publish_document') return publish(context, catalog, card);
    if (card.action === 'approve_designs') return approve(context, catalog, card);
    return setLink(context, card);
  };
}

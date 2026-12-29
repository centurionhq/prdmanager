/**
 * The person's click on an export or import card (SDD-155; WO-1073, WO-1084, WO-1087): the only thing that
 * queues an export, reads something from outside or makes a design of it from a conversation. What was fetched
 * is held in the card the server keeps: the person looks at it and confirms again before a design exists.
 */
import { randomUUID } from 'node:crypto';
import { can, type ConstruirCard, type ConstruirCardAnswer, type ExportCard, type ImportCard, type ImportedCard } from '@prdm/contracts';
import { userAgentOf } from '../../api/projects.js';
import { assertStorable, DesignStoreError } from '../../design/store.js';
import { ConflictError, ForbiddenError, ValidationError } from '../../errors.js';
import type { Exporter } from '../../export/exporter.js';
import { ImportError, importFailureMessage, type ImportContext, type Importer } from '../../import/importer.js';
import { safeErrorFields } from '../safe-error.js';
import type { CardCreation, CardEffect, ConfirmContext } from './card-confirm.js';

export interface Exchange {
  exporter: Exporter;
  importer: Importer;
}

export type ExchangeCard = ExportCard | ImportCard | ImportedCard;

export const isExchangeCard = (card: ConstruirCard): card is ExchangeCard =>
  card.kind === 'confirm' && (card.action === 'export_design' || card.action === 'import_design' || card.action === 'create_imported_design');

type Answer = Extract<ConstruirCardAnswer, { kind: 'confirm' }>;

const importContext = ({ access }: ConfirmContext): ImportContext => ({ org: access.org, project: access.project, userId: access.userId, repos: access.tenantDb });

/** The person's answer, and what the model is told of the card: never the fetched content. */
const effect = (card: ExchangeCard, userMessage: string, next?: ImportCard | ImportedCard): CardEffect => ({
  userMessage,
  answeredCard: { action: card.action, title: card.title },
  ...(next ? { card: next } : {}),
});

async function audit({ access, req }: ConfirmContext, action: string, target: string, metadata: Record<string, unknown>): Promise<void> {
  await access.tenantDb.auditLog
    .record({ projectId: access.project.id, actorType: 'user', actorId: access.userId, action, target, metadata: { ...metadata, via: 'construir' }, ip: req.ip, userAgent: userAgentOf(req) })
    .catch((error: unknown) => req.log.warn({ step: 'audit', ...safeErrorFields(error) }, 'a step after confirming a card failed'));
}

async function exportDesign(context: ConfirmContext, exporter: Exporter, card: ExportCard): ReturnType<CardCreation> {
  const { access, conversation } = context;
  const design = await access.tenantDb.designs.findById(card.designId);
  if (!design || design.projectId !== access.project.id || design.conversationId !== conversation.id) throw new ConflictError('that design is no longer part of this conversation');
  const request = { format: card.format, ...(card.viewport ? { viewport: card.viewport } : {}) };
  const job = await exporter.ask(access.org.id, design, request, access.userId, access.subject);
  return async () => effect(card, `Confirmé: se encoló la exportación ${job.id}.`);
}

async function makeDesign(context: ConfirmContext, importer: Importer, card: ImportCard | ImportedCard, imported: { title: string; files: { path: string; content: string }[] }, source: string): Promise<CardEffect> {
  const design = await importer.create(importContext(context), imported, context.conversation.id);
  await audit(context, 'design.imported', design.id, { source });
  return effect(card, `Confirmé: se creó el diseño ${design.id}.`);
}

/** The files the person left ticked, never one the card did not name. */
function chosenRequest(card: ImportCard, paths: readonly string[] | undefined): ImportCard['request'] {
  if (!paths) return card.request;
  const { request } = card;
  if (request.source !== 'repository' || paths.some((path) => !request.paths.includes(path))) throw new ValidationError('the card does not offer those files');
  return { ...request, paths: request.paths.filter((path) => paths.includes(path)) };
}

async function importDesign(context: ConfirmContext, importer: Importer, card: ImportCard, answer: Answer): ReturnType<CardCreation> {
  const request = chosenRequest(card, answer.paths);
  const refused = importer.refusal(request, context.access.org.slug);
  if (refused) throw new ConflictError(refused);
  // Reading from outside creates nothing: a failure is answered in the conversation, and the card offered again.
  const failed = (failure: string) => async () => effect(card, 'No se importó nada.', { ...card, request, id: randomUUID(), failure: failure.slice(0, 500) });
  try {
    const { imported } = await importer.gather(importContext(context), request);
    assertStorable(imported.files);
    // A capture asks nothing of the network and holds nothing to look at first.
    if (request.source === 'capture') {
      const made = await makeDesign(context, importer, card, imported, request.source);
      return async () => made;
    }
    const title = imported.title.replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 200) || 'Importado';
    const next: ImportedCard = {
      id: randomUUID(),
      kind: 'confirm',
      action: 'create_imported_design',
      title,
      source: request.source,
      notes: imported.notes.map((note) => note.slice(0, 500)).slice(0, 20),
      files: imported.files,
    };
    return async () => effect(card, 'Confirmé: traje la vista previa. Todavía no se creó nada.', next);
  } catch (error: unknown) {
    if (error instanceof ImportError) return failed(importFailureMessage(error.code));
    if (error instanceof DesignStoreError) return failed(error.message);
    throw error;
  }
}

export async function resolveExchangeCard(context: ConfirmContext, exchange: Exchange, card: ExchangeCard, answer: Answer): Promise<CardCreation> {
  if (!can(context.access.subject, card.action === 'export_design' ? 'view' : 'edit_document')) throw new ForbiddenError();
  if (!answer.confirmed) return async () => async () => effect(card, 'No, no lo crees.');
  return async () => {
    if (card.action === 'export_design') return exportDesign(context, exchange.exporter, card);
    if (card.action === 'import_design') return importDesign(context, exchange.importer, card, answer);
    const made = await makeDesign(context, exchange.importer, card, card, card.source);
    return async () => made;
  };
}

/**
 * The person's click on a design system card (SDD-153, WO-1012 and WO-1014): the only thing that writes a
 * system from a conversation, with their permissions and by the same functions as the screens' routes. What
 * the model proposed is in the card; names and files the person adds come with the answer and are untrusted.
 */
import { can, type ConstruirCardAnswer, type ConstruirEvent, type DesignSystemCard, type DesignSystemDocument, type DesignSystemOrigin, type DesignSystemView } from '@prdm/contracts';
import { applyDesignSystemChanges } from '../../design/design-system-changes.js';
import { lookUpSystem, type FoundSystem } from '../../design/find-system.js';
import { activateProjectSystem, activationNeedsAdmin, approveSystem, blankDocument, createSystem, saveSystem } from '../../design/project-systems.js';
import { unpackSystem } from '../../design/system-archive.js';
import type { DesignSystemCatalog } from '../../design/system-catalog.js';
import { documentFromFiles } from '../../design/system-from-files.js';
import { designSystemFromImport } from '../../import/design-system.js';
import { ImportError, importFailureMessage, type Importer } from '../../import/importer.js';
import { ConflictError, ForbiddenError, NotFoundError, RateLimitedError, ValidationError } from '../../errors.js';
import { reconcileAgentTokens, reserveAgentTokens, todayUsageDate } from '../agent-quota.js';
import { userAgentOf } from '../../api/projects.js';
import { safeErrorFields } from '../safe-error.js';
import type { CardCreation, CardEffect, ConfirmContext } from './card-confirm.js';

type Answer = Extract<ConstruirCardAnswer, { kind: 'confirm' }>;
const NAME_MAX = 80;

interface Written {
  /** What the person's message says: ids and numbers only, never words of the model or of a file. */
  message: string;
  view: DesignSystemView;
  audit?: { action: string; target: string; version?: number };
}

interface Scope {
  context: ConfirmContext;
  catalog: DesignSystemCatalog;
  importer?: Importer;
  card: DesignSystemCard;
  answer: Answer;
}

async function existing({ context, catalog }: Scope, id: string): Promise<FoundSystem & { document: DesignSystemDocument }> {
  const found = await lookUpSystem(catalog, context.access.tenantDb.designSystems, context.access.project.id, id);
  if (!found?.document) throw new NotFoundError();
  return { ...found, document: found.document };
}

/**
 * A system made from a conversation spends the design quota, by what is written (about four characters a token).
 * What is not created is not charged, and without quota nothing is written and the card stays to be answered.
 */
async function spendingDesignQuota<T>({ pool, env, access }: ConfirmContext, document: unknown, write: () => Promise<T>): Promise<T> {
  const tokens = Math.ceil(JSON.stringify(document).length / 4);
  const day = todayUsageDate();
  const reserved = await reserveAgentTokens(pool, access.org.id, tokens, env.agentQuotas, day, 'design');
  if (!reserved.ok) throw new RateLimitedError('this organization has used its design quota for today');
  return write().catch(async (error: unknown) => {
    await reconcileAgentTokens(pool, access.org.id, tokens, 0, day, 'design');
    throw error;
  });
}

async function create(scope: Scope, document: unknown, origin: DesignSystemOrigin): Promise<Written> {
  const { access } = scope.context;
  const created = await spendingDesignQuota(scope.context, document, () => createSystem(access.tenantDb.designSystems, access.project.id, { document, origin, createdBy: access.userId }));
  return {
    message: `Confirmé: se creó el borrador de design system ${created.id}.`,
    view: { view: 'system', id: created.id, name: created.name },
    audit: { action: 'design_system.created', target: created.id, version: created.version },
  };
}

/** Someone else saved while the card was waiting: nothing is written, and the history shows what there is. */
async function moved(scope: Scope, id: string, what: string): Promise<Written> {
  const current = await existing(scope, id);
  return {
    message: `No se ${what} ${id}: hay una versión ${current.version} más nueva. No se pisó nada.`,
    view: { view: 'history', id, name: current.name, newer: current.version },
  };
}

/**
 * Reads the site or the repository through the single egress and makes the draft. A refusal or a failure is a
 * conflict with its reason: nothing is written or charged, and the card stays to be answered.
 */
async function fromSource(scope: Scope, { request }: Extract<DesignSystemCard['change'], { operation: 'from_source' }>, name: string): Promise<Written> {
  const { context, importer } = scope;
  const { access } = context;
  const refused = importer ? importer.refusal(request, access.org.slug) : 'Este servidor no importa desde afuera.';
  if (!importer || refused) throw new ConflictError(refused!);
  const importContext = { org: access.org, project: access.project, userId: access.userId, repos: access.tenantDb };
  const read = async () => designSystemFromImport(name, (await importer.gather(importContext, request)).imported).document;
  const document = await read().catch((error: unknown) => {
    if (error instanceof ImportError) throw new ConflictError(importFailureMessage(error.code));
    if (error instanceof ValidationError) throw new ConflictError(error.message);
    throw error;
  });
  const ref = request.source === 'url' ? request.url : request.repository;
  return create(scope, document, { kind: 'import', ref: ref.slice(0, 200) });
}

const named = (name: string | undefined, fallback: string): string => (name?.trim() || fallback).slice(0, NAME_MAX);

async function write(scope: Scope): Promise<Written> {
  const { context, catalog, card, answer } = scope;
  const { access } = context;
  const systems = access.tenantDb.designSystems;
  const projectId = access.project.id;
  const { change } = card;

  switch (change.operation) {
    case 'create': {
      const name = named(answer.name, card.title);
      const base = change.from ? (await existing(scope, change.from.id)).document : blankDocument(name);
      return create(scope, { ...applyDesignSystemChanges(base, change.changes), name }, { kind: 'conversation', ...(change.from ? { ref: change.from.id } : {}) });
    }
    case 'duplicate': {
      const source = await existing(scope, change.systemId);
      const name = named(change.changes?.name, `${source.name} (copia)`);
      return create(scope, { ...applyDesignSystemChanges(source.document, change.changes), name }, { kind: 'conversation', ref: source.id });
    }
    case 'from_files': {
      const { document } = documentFromFiles(named(answer.name, card.title), answer.files!);
      return create(scope, document, { kind: 'files' });
    }
    case 'from_source':
      return fromSource(scope, change, named(answer.name, card.title));
    case 'import': {
      // The name the person wrote goes in with the system: a second request for it could leave a copy behind.
      const document = unpackSystem(Buffer.from(answer.archive!, 'base64')) as DesignSystemDocument;
      return create(scope, answer.name?.trim() ? { ...document, name: named(answer.name, '') } : document, { kind: 'import' });
    }
    case 'edit': {
      const current = await existing(scope, change.systemId);
      if (current.version !== change.version) return moved(scope, change.systemId, 'guardó');
      const saved = await saveSystem(systems, projectId, change.systemId, change.version, applyDesignSystemChanges(current.document, change.changes), access.userId).catch(async (error: unknown) => {
        if (error instanceof ConflictError) return null;
        throw error;
      });
      if (!saved) return moved(scope, change.systemId, 'guardó');
      return {
        message: `Confirmé: se guardó la versión ${saved.version} de ${saved.id}.`,
        view: { view: 'system', id: saved.id, name: saved.name },
        audit: { action: 'design_system.edited', target: saved.id, version: saved.version },
      };
    }
    case 'approve': {
      const approved = await approveSystem(systems, projectId, change.systemId, change.version, access.userId).catch(async (error: unknown) => {
        if (error instanceof ConflictError) return null;
        throw error;
      });
      if (!approved) return moved(scope, change.systemId, 'aprobó');
      return {
        message: `Confirmé: aprobé la versión ${change.version} de ${approved.id}.`,
        view: { view: 'history', id: approved.id, name: approved.name, approved: true },
        audit: { action: 'design_system.approved', target: approved.id, version: change.version },
      };
    }
    case 'activate': {
      await activateProjectSystem(catalog, systems, projectId, access.subject, change.systemId, access.userId);
      return {
        message: `Confirmé: quedó por defecto ${change.systemId}.`,
        view: { view: 'catalog' },
        audit: { action: 'design_system.activated', target: change.systemId },
      };
    }
  }
}

/** Refuses, before the card is claimed, what this person may not do or has not sent what it needs. */
async function assertAnswerable({ context, catalog, card, answer }: Scope): Promise<void> {
  const { access } = context;
  const { change } = card;
  if (!can(access.subject, change.operation === 'approve' ? 'manage_project_settings' : 'edit_document')) throw new ForbiddenError();
  if (change.operation === 'activate' && !can(access.subject, 'manage_project_settings')) {
    if (await activationNeedsAdmin(catalog, access.tenantDb.designSystems, access.project.id, change.systemId)) throw new ForbiddenError();
  }
  if (change.operation === 'from_files' && !answer.files) throw new ValidationError('attach the files again');
  if (change.operation === 'import' && !answer.archive) throw new ValidationError('attach the .zip again');
}

export async function resolveDesignSystemCard(context: ConfirmContext, catalog: DesignSystemCatalog, card: DesignSystemCard, answer: Answer, importer?: Importer): Promise<CardCreation> {
  if (!answer.confirmed) return async () => async () => ({ userMessage: 'No, no lo crees.' });
  const scope: Scope = { context, catalog, importer, card, answer };
  await assertAnswerable(scope);
  return async () => {
    const written = await write(scope);
    return async (): Promise<CardEffect> => {
      const { access, req } = context;
      if (written.audit) {
        const { action, target, version } = written.audit;
        await access.tenantDb.auditLog
          .record({ projectId: access.project.id, actorType: 'user', actorId: access.userId, action, target, metadata: { via: 'construir', ...(version ? { version } : {}) }, ip: req.ip, userAgent: userAgentOf(req) })
          .catch((error: unknown) => req.log.warn({ step: 'audit', ...safeErrorFields(error) }, 'a step after confirming a card failed'));
      }
      const openingEvents: ConstruirEvent[] = [{ type: 'design_system', view: written.view }];
      return { userMessage: written.message, openingEvents };
    };
  };
}

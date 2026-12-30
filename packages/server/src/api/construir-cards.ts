/**
 * `POST .../construir/conversations/:id/card` (SDD-140, WO-900): answers the pending card and streams the
 * turn that follows. The answer is checked against the persisted card, and the card is used once.
 */
import { can, construirCardAnswerSchema, construirCardSchema, DESIGN_SYSTEM_UPLOAD, type ConstruirCard, type ConstruirCardAnswer } from '@prdm/contracts';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { describeAnswers } from '../agent/construir/card-answer.js';
import { resolveConfirmation, type CardCreation, type ConfirmContext } from '../agent/construir/card-confirm.js';
import { isDeliveryCard, resolveDeliveryCard } from '../agent/construir/delivery-card.js';
import { resolveDesignSystemCard } from '../agent/construir/design-system-card.js';
import { isContentCard, resolveContentCard } from '../agent/construir/content-card.js';
import { isExchangeCard, resolveExchangeCard, type Exchange } from '../agent/construir/exchange-card.js';
import { prepareConstruirTurn } from '../agent/construir/turn.js';
import type { DesignSystemCatalog } from '../design/system-catalog.js';
import { ConflictError, ForbiddenError, NotFoundError, RateLimitedError, ValidationError } from '../errors.js';
import { discardCopy } from '../design/copy.js';
import { signImportPreviewToken } from '../preview/import-token.js';
import { IMPORT_PREVIEW_PATH_PREFIX } from '../preview/listener.js';
import { CONSTRUIR_ROUTE_PREFIX, requireConstruirAccess, requireOwnConversation, turnIdOf, type ConversationRouteParams } from './construir-access.js';
import type { RegisterConstruirConversationRoutesOptions } from './construir-conversations.js';

const NOT_PENDING = 'that card is no longer pending';

/** Checks `answer` against the card; what it returns runs once the card has been claimed. */
async function resolveAnswer(context: ConfirmContext, catalog: DesignSystemCatalog, exchange: Exchange | undefined, card: ConstruirCard, answer: ConstruirCardAnswer): Promise<CardCreation> {
  if (card.kind === 'questions' && answer.kind === 'questions') {
    const { userMessage, answers } = describeAnswers(card, answer);
    return async () => async () => ({ userMessage, answeredCard: { ...card, answers } });
  }
  if (card.kind === 'confirm' && answer.kind === 'confirm') {
    if (isContentCard(card)) return resolveContentCard(context, card, answer);
    if (isDeliveryCard(card)) return resolveDeliveryCard(context, catalog, card, answer);
    if (isExchangeCard(card)) {
      if (!exchange) throw new ConflictError('this server does not export or import');
      return resolveExchangeCard(context, exchange, card, answer);
    }
    return card.action === 'design_system' ? resolveDesignSystemCard(context, catalog, card, answer, exchange?.importer) : resolveConfirmation(context, card, answer.confirmed, answer.text, answer.variant, answer.name);
  }
  throw new ValidationError('the answer does not match the card');
}

export function registerConstruirCardRoutes(app: FastifyInstance, opts: RegisterConstruirConversationRoutesOptions): void {
  const { turnRunner, rateLimiter } = opts;

  /** The address, on the preview origin, of what the pending import card holds. */
  app.post<{ Params: ConversationRouteParams }>(`${CONSTRUIR_ROUTE_PREFIX}/:conversationId/import-preview`, { config: { access: { kind: 'session' } } }, async (req) => {
    const access = await requireConstruirAccess(opts, req, req.params);
    const conversation = await requireOwnConversation(access, req.params.conversationId);
    const card = construirCardSchema.safeParse(conversation.card);
    if (!card.success || card.data.kind !== 'confirm' || card.data.action !== 'create_imported_design') throw new NotFoundError();
    if (!opts.env.preview) throw new ConflictError('design previews are not configured on this server (PRDM_PREVIEW_URL)');
    const claims = { org: access.org.slug, project: access.project.slug, conversation: conversation.id, card: card.data.id, user: access.userId };
    return { url: `${opts.env.preview.url}${IMPORT_PREVIEW_PATH_PREFIX}${signImportPreviewToken(claims, opts.env.betterAuthSecret).token}` };
  });

  /** «Deshacer» of a copy (WO-963): off the board, while it is still as it was made. */
  app.post<{ Params: ConversationRouteParams & { designId: string } }>(`${CONSTRUIR_ROUTE_PREFIX}/:conversationId/designs/:designId/discard-copy`, { config: { access: { kind: 'session' } } }, async (req) => {
    const access = await requireConstruirAccess(opts, req, req.params);
    const conversation = await requireOwnConversation(access, req.params.conversationId);
    if (!can(access.subject, 'edit_document')) throw new ForbiddenError();
    const design = z.uuid().safeParse(req.params.designId).success ? await access.tenantDb.designs.findById(req.params.designId) : null;
    if (!design || design.projectId !== access.project.id || design.conversationId !== conversation.id) throw new NotFoundError();
    await discardCopy(access, design);
    return { designId: design.id };
  });

  app.post<{ Params: ConversationRouteParams; Body: unknown }>(`${CONSTRUIR_ROUTE_PREFIX}/:conversationId/card`, // A confirmed design system card may carry an attached .zip or text files.
  { config: { access: { kind: 'session' } }, bodyLimit: 2 * DESIGN_SYSTEM_UPLOAD.maxArchiveBytes }, async (req, reply) => {
    const access = await requireConstruirAccess(opts, req, req.params);
    const answer = construirCardAnswerSchema.safeParse(req.body);
    if (!answer.success) throw new ValidationError('invalid body');
    const rateLimit = await rateLimiter.check(req, access.userId);
    if (!rateLimit.allowed) {
      void reply.header('retry-after', String(rateLimit.retryAfterSeconds));
      throw new RateLimitedError();
    }
    const conversation = await requireOwnConversation(access, req.params.conversationId);
    const card = construirCardSchema.safeParse(conversation.card);
    if (!card.success || card.data.id !== answer.data.cardId) throw new ConflictError(NOT_PENDING);
    const apply = await resolveAnswer({ pool: opts.pool, graphDb: opts.graphDb, env: opts.env, access, conversation, req }, opts.catalog, opts.exchange, card.data, answer.data);

    await turnRunner.run({
      req,
      reply,
      orgId: access.org.id,
      userId: access.userId,
      conversationId: conversation.id,
      turnId: turnIdOf(req),
      // Claimed only once the quota is reserved, so a turn that cannot run leaves the card to answer later.
      prepare: async (usageDate) => {
        if (!(await access.tenantDb.agent.conversations.takeCard(conversation.id, card.data.id))) throw new ConflictError(NOT_PENDING);
        // Nothing created gives the card back, so the person can try again; a later failure does not.
        const finish = await apply().catch(async (error: unknown) => {
          await access.tenantDb.agent.conversations.setCard(conversation.id, card.data);
          throw error;
        });
        const effect = await finish();
        const fresh = await requireOwnConversation(access, conversation.id);
        return prepareConstruirTurn(opts, { access, conversation: fresh, log: req.log, usageDate, answeredCard: card.data, ...effect });
      },
    });
  });
}

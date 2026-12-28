/**
 * `POST .../construir/conversations/:id/card` (SDD-140, WO-900): answers the pending card and streams the
 * turn that follows. The answer is checked against the persisted card, and the card is used once.
 */
import { construirCardAnswerSchema, construirCardSchema, type ConstruirCard, type ConstruirCardAnswer } from '@prdm/contracts';
import type { FastifyInstance } from 'fastify';
import { describeAnswers } from '../agent/construir/card-answer.js';
import { prepareConstruirTurn } from '../agent/construir/turn.js';
import { ConflictError, RateLimitedError, ValidationError } from '../errors.js';
import { CONSTRUIR_ROUTE_PREFIX, requireConstruirAccess, requireOwnConversation, type ConversationRouteParams } from './construir-access.js';
import type { RegisterConstruirConversationRoutesOptions } from './construir-conversations.js';

const NOT_PENDING = 'that card is no longer pending';

/** Checks `answer` against the card; what it returns runs once the card has been claimed. */
function resolveAnswer(card: ConstruirCard, answer: ConstruirCardAnswer): () => Promise<string> {
  if (card.kind === 'questions' && answer.kind === 'questions') {
    const message = `Mis respuestas:\n${describeAnswers(card, answer)}`;
    return async () => message;
  }
  throw new ValidationError('the answer does not match the card');
}

export function registerConstruirCardRoutes(app: FastifyInstance, opts: RegisterConstruirConversationRoutesOptions): void {
  const { turnRunner, rateLimiter } = opts;

  app.post<{ Params: ConversationRouteParams; Body: unknown }>(`${CONSTRUIR_ROUTE_PREFIX}/:conversationId/card`, { config: { access: { kind: 'session' } } }, async (req, reply) => {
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
    const apply = resolveAnswer(card.data, answer.data);

    await turnRunner.run({
      req,
      reply,
      orgId: access.org.id,
      userId: access.userId,
      // Claimed only once the quota is reserved, so a turn that cannot run leaves the card to answer later.
      prepare: async (usageDate) => {
        if (!(await access.tenantDb.agent.conversations.takeCard(conversation.id, card.data.id))) throw new ConflictError(NOT_PENDING);
        const userMessage = await apply();
        const fresh = await requireOwnConversation(access, conversation.id);
        return prepareConstruirTurn(opts, { access, conversation: fresh, userMessage, usageDate });
      },
    });
  });
}

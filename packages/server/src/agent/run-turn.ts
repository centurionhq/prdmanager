/**
 * One agent turn streamed over SSE (WO-898, extracted from `../api/documents-agent.ts` so Construir's
 * conversations run the very same thing): one active stream per user, quota reservation and reconciliation,
 * history replay, heartbeat, abort on «Detener», session revocation or shutdown, and persistence of the transcript,
 * message by message as the turn goes, so a restart loses no more than what was being written. A dropped
 * connection aborts nothing: the turn ends and is saved.
 *
 * Permissions, the rate limit and resolving what the turn is about are the route's job, done before
 * calling {@link AgentTurnRunner.run}. One runner serves every route family, so "one active stream per
 * user" (SDD-009; this server runs as a single instance, ADR-006) holds across all of them.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { createTenantDb, type AgentMessageRecord } from '@prdm/db';
import { ConflictError, RateLimitedError } from '../errors.js';
import type { ServerEnv } from '../env.js';
import { boundMessagesForResend, DEFAULT_MAX_HISTORY_MESSAGES, meteredLlmClient, runAgentLoop, sealReplayedHistory, toolCallSequenceIssues, withValidArguments, CHAT_CONTINUE_INSTRUCTION, type AgentLoopEvent, type AgentLoopFinishReason, type AgentTranscriptMessage } from './agent-loop.js';
import type { TurnVerification } from './verify-turn.js';
import { reconcileAgentTokens, reserveAgentTokens, sumTokenBreakdown, todayUsageDate } from './agent-quota.js';
import type { AgentStreamRevocationHub } from './agent-stream-revocation.js';
import { DEEPSEEK_MAX_OUTPUT_TOKENS } from './deepseek-client.js';
import { fenceDesignContext } from './design-context.js';
import type { LlmClient, LlmMessage, LlmToolCall } from './llm-client.js';
import { safeErrorFields } from './safe-error.js';
import type { AgentTool, AgentToolContext } from './tools/index.js';

/**
 * WO-491 (SDD-040/PRD-020): how often the stream says "still here" while waiting on the model. Short
 * enough to beat the idle timeouts of intermediaries the stream passes through, long enough that a
 * multi-minute thinking phase does not flood the client with events.
 */
const HEARTBEAT_INTERVAL_MS = 10_000;

/** How many times a chat answer cut by the output limit is asked to go on. */
const MAX_CONTINUATIONS = 2;

/** How long a shutdown waits for the turns to end, and then for the ones it cut to be saved. */
const DRAIN_GRACE_MS = 45_000;
const DRAIN_SAVE_MS = 10_000;
/** The abort reason that says it was the server, not the person. */
const RESTART = 'server_restart';

export interface DrainOptions {
  graceMs?: number;
  saveMs?: number;
}

/** Anything a turn can put on the stream: the loop's events, or a route's own (`{type, ...}`). */
export interface TurnEvent {
  type: string;
}

interface SseSink {
  write: (chunk: string) => void;
  writableEnded?: boolean;
  destroyed?: boolean;
}

/** Structurally typed against just the `write` method every real and Fastify-injected `reply.raw` has —
 * avoids importing Node's own `ServerResponse` type just for this one call site.
 *
 * WO-470 (SDD-035/PRD-016): writing to a socket the client already closed throws, and that throw used to
 * escape past the loop and cost the caller the turn's whole transcript. A disconnected reader is the
 * expected end of an SSE stream, not an error: the events simply have nowhere to go, while the turn's
 * output still has somewhere to be persisted. */
function sendSseEvent<E extends TurnEvent>(raw: SseSink, event: E): void {
  if (raw.writableEnded === true || raw.destroyed === true) return;
  try {
    raw.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  } catch {
    // The reader went away mid-turn. Persistence is what still matters.
  }
}

/** Node's default `server.requestTimeout` is 5 minutes — verified against the real DeepSeek API (never
 * in CI) to be too short: this account's model runs in "thinking mode" and can take several minutes to
 * produce even a trivial completion's first token. Disables the timeout for this one hijacked SSE
 * response only (never globally), so every other route keeps its slowloris protection.
 *
 * Always passes an explicit no-op callback: Node's real `OutgoingMessage.setTimeout` tolerates omitting
 * it, but Fastify's test-injection mock (`light-my-request`'s `Response.setTimeout`) unconditionally does
 * `this.on('timeout', callback)`, which throws on `undefined` — passing a callback keeps this safe under
 * both a real server and `.inject()`-based tests. */
export function disableRequestTimeout(raw: { setTimeout?: (msecs: number, callback: () => void) => unknown }): void {
  raw.setTimeout?.(0, () => {});
}

function toLlmMessage(row: AgentMessageRecord): LlmMessage {
  return {
    role: row.role,
    content: row.role === 'user' ? fenceDesignContext(row.content) : row.content,
    // Turns cut before the loop cleaned them up were saved with half-written arguments.
    ...(row.toolCalls ? { toolCalls: (row.toolCalls as LlmToolCall[]).map(withValidArguments) } : {}),
    ...(row.toolCallId ? { toolCallId: row.toolCallId } : {}),
    ...(row.toolName ? { name: row.toolName } : {}),
    ...(row.reasoningContent ? { reasoningContent: row.reasoningContent } : {}),
  };
}

/** WO-1111: what a sub-turn the code launches gets: the model, metered against this turn, and its abort. */
export interface SubTurn {
  llmClient: LlmClient;
  signal?: AbortSignal;
}

/** What a route knows about one turn, resolved once the quota has been reserved. */
export interface PreparedTurn {
  conversationId: string;
  systemPrompt: string;
  /** The person's message: persisted, and the last thing the model reads. */
  userMessage: string;
  /** ADR-015 H2: what changes from turn to turn, sent right before the message and never persisted, so the
   * prefix the provider caches stays put. */
  turnContext?: string;
  /** ADR-015 H2: one hash per prompt section, logged so a prefix that stopped being cached can be traced. */
  promptSections?: readonly { name: string; hash: string }[];
  tools: readonly AgentTool[];
  toolCtx: AgentToolContext;
  /** Sent before the model is called. */
  openingEvents?: readonly TurnEvent[];
  /** Sent right before `done`, once it is known how the turn ended. */
  closingEvents?: (finishReason: AgentLoopFinishReason) => TurnEvent[];
  /** WO-975: what the loop runs after a write the model did not check. */
  verification?: TurnVerification;
  /** WO-1111: runs once the stream is open; its message goes right before the person's and is not saved. */
  preamble?: (subTurn: SubTurn) => Promise<LlmMessage | null>;
  /** WO-1111: runs once, after the turn's first write; its message is for the model and is not saved. */
  review?: (subTurn: SubTurn) => Promise<LlmMessage | null>;
  /** Events the tools queued since the last drain; they follow the loop event that produced them. */
  drainEvents?: () => TurnEvent[];
}

export interface AgentTurnRunnerDeps {
  pool: Pool;
  env: ServerEnv;
  llmClient: LlmClient;
  /** Stamped onto every assistant message (SDD-009 §Persistencia: `agent_messages.model`). */
  model?: string;
  clock?: () => Date;
  /** WO-253/WO-258: lets a revoked session's stream be aborted instantly. */
  agentStreamRevocationHub?: AgentStreamRevocationHub;
}

export interface RunTurnInput {
  req: FastifyRequest;
  reply: FastifyReply;
  orgId: string;
  userId: string;
  /** What {@link AgentTurnRunner.stop} names: without both, only a session revocation aborts the turn. */
  conversationId?: string;
  turnId?: string;
  /** Throwing here releases the reservation and answers as a normal HTTP error. */
  prepare(usageDate: string): Promise<PreparedTurn>;
}

export interface AgentTurnRunner {
  run(input: RunTurnInput): Promise<void>;
  /** Aborts that turn and resolves once it is saved. `false`: it was not running; if it arrives later, it
   * starts stopped. The caller has checked that the conversation is this user's. */
  stop(turn: StoppedTurn): Promise<boolean>;
  /** Whether any turn is running. */
  busy(): boolean;
  /** Takes no new turns, waits for the ones running and cuts those that do not end. Always resolves. */
  drain(options?: DrainOptions): Promise<void>;
}

export interface StoppedTurn {
  userId: string;
  conversationId: string;
  turnId: string;
}

interface ActiveTurn {
  conversationId?: string;
  turnId?: string;
  controller: AbortController;
  done: Promise<void>;
}

export function createAgentTurnRunner(deps: AgentTurnRunnerDeps): AgentTurnRunner {
  const { pool, env, llmClient, model, clock = () => new Date(), agentStreamRevocationHub } = deps;
  const activeTurns = new Map<string, ActiveTurn>();
  /** A stop that got here before its turn did. One per user, so it cannot grow past them. */
  const earlyStops = new Map<string, Omit<StoppedTurn, 'userId'>>();

  async function stop({ userId, conversationId, turnId }: StoppedTurn): Promise<boolean> {
    const active = activeTurns.get(userId);
    if (active?.conversationId !== conversationId || active.turnId !== turnId) {
      earlyStops.set(userId, { conversationId, turnId });
      return false;
    }
    active.controller.abort();
    await active.done;
    return true;
  }

  let draining = false;

  async function endedWithin(ms: number): Promise<boolean> {
    const ended = Promise.all([...activeTurns.values()].map((turn) => turn.done)).then(() => true);
    return Promise.race([ended, sleep(ms, false, { ref: false })]);
  }

  async function drain({ graceMs = DRAIN_GRACE_MS, saveMs = DRAIN_SAVE_MS }: DrainOptions = {}): Promise<void> {
    draining = true;
    if (await endedWithin(graceMs)) return;
    for (const turn of activeTurns.values()) turn.controller.abort(RESTART);
    await endedWithin(saveMs);
  }

  async function run({ req, reply, orgId, userId, conversationId: askedFor, turnId, prepare }: RunTurnInput): Promise<void> {
    if (draining) throw new ConflictError('El servidor se está reiniciando. Probá de nuevo en un minuto.');
    if (activeTurns.has(userId)) throw new ConflictError('an agent conversation is already streaming for this user');
    const controller = new AbortController();
    let finished!: () => void;
    activeTurns.set(userId, { conversationId: askedFor, turnId, controller, done: new Promise<void>((resolve) => (finished = resolve)) });
    const early = earlyStops.get(userId);
    if (early && early.conversationId === askedFor && early.turnId === turnId) {
      earlyStops.delete(userId);
      controller.abort();
    }
    // WO-253/WO-258: a session revoked mid-turn aborts through the same controller as «Detener».
    agentStreamRevocationHub?.register(userId, controller);

    // Declared outside the `try` below so `finally`, a separate block scope, can still reach it.
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    try {
      // Reserved *before* the model is ever called (SDD-009 "reserva de tokens antes de llamar (los
      // turnos concurrentes no exceden la cuota)"), reconciled once the turn finishes.
      const usageDate = todayUsageDate(clock);
      const reservationTokens = env.agentQuotas.reservationTokens.chat;
      const reservation = await reserveAgentTokens(pool, orgId, reservationTokens, env.agentQuotas, usageDate);
      // WO-494 (SDD-040): distinct from the per-user rate limit. A daily quota will not come back in a
      // moment, so the message says so.
      if (!reservation.ok) throw new RateLimitedError(reservation.reason === 'global_quota_exceeded' ? 'the shared daily token budget is exhausted' : 'this organization has used its daily token budget');

      const tenantDb = createTenantDb(pool).forOrg(orgId);
      let turn: PreparedTurn;
      let messages: LlmMessage[];
      try {
        turn = await prepare(usageDate);
        // A turn stopped before it said anything is saved empty, to say how it ended: not for the model.
        const priorMessages = (await tenantDb.agent.messages.listForConversation(turn.conversationId)).filter((row) => row.role !== 'assistant' || row.content !== '' || row.toolCalls);
        await tenantDb.agent.messages.append({ conversationId: turn.conversationId, role: 'user', content: turn.userMessage });
        messages = [
          { role: 'system', content: turn.systemPrompt },
          // A turn cut by a kill may have left calls whose results were never saved.
          ...sealReplayedHistory(priorMessages.map(toLlmMessage)),
          ...(turn.turnContext ? [{ role: 'user' as const, content: turn.turnContext }] : []),
          { role: 'user', content: fenceDesignContext(turn.userMessage) },
        ];
      } catch (error: unknown) {
        await reconcileAgentTokens(pool, orgId, reservationTokens, 0, usageDate);
        throw error;
      }
      const { conversationId, tools, toolCtx } = turn;
      if (turn.promptSections) req.log.info({ conversationId, promptSections: turn.promptSections }, 'agent prompt composed');

      // WO-471/WO-505 (SDD-035/SDD-042): checked on the *bounded* list, which is what reaches the provider.
      // Logged rather than thrown: refusing to answer would turn a recoverable history defect into an outage.
      const sequenceIssues = toolCallSequenceIssues(boundMessagesForResend(messages, DEFAULT_MAX_HISTORY_MESSAGES));
      if (sequenceIssues.length > 0) req.log.warn({ conversationId, issues: sequenceIssues }, 'replayed agent history violates the tool-call sequence invariant');

      reply.hijack();
      disableRequestTimeout(reply.raw);
      reply.raw.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      });
      for (const event of turn.openingEvents ?? []) sendSseEvent(reply.raw, event);

      // WO-491: until the first token arrives the socket is otherwise silent, possibly for minutes.
      const turnStartedAt = clock().getTime();
      heartbeat = setInterval(() => sendSseEvent(reply.raw, { type: 'heartbeat', elapsedMs: clock().getTime() - turnStartedAt } satisfies AgentLoopEvent), HEARTBEAT_INTERVAL_MS);

      const side = meteredLlmClient(llmClient);
      const subTurn: SubTurn = { llmClient: side.llmClient, signal: controller.signal };
      const preamble = await (controller.signal.aborted ? undefined : turn.preamble?.(subTurn))?.catch((error: unknown) => {
        req.log.warn({ conversationId, ...safeErrorFields(error) }, 'the turn preamble failed');
        return null;
      });
      if (preamble) messages.splice(-1, 0, preamble);
      const { review } = turn;
      const verification = turn.verification && { ...turn.verification, ...(review ? { review: () => review(subTurn) } : {}) };

      // WO-470 (SDD-035/PRD-016): the loop does not throw -- it returns what it produced plus a
      // `finishReason`, so an aborted or failed turn persists its partial transcript.
      // How many of the turn's messages are saved. `agent_messages` is append-only, so how it ended goes on
      // the last one to be written; with all of them already saved, an empty message carries it.
      let saved = 0;
      const persist = async (produced: readonly AgentTranscriptMessage[], finishReason: AgentLoopFinishReason | null) => {
        let pending = produced.slice(saved);
        if (finishReason && pending.length === 0 && saved > 0) pending = [{ role: 'assistant', content: '' }];
        // WO-256: one batched insert instead of one `append` per message.
        await tenantDb.agent.messages.appendMany(
          pending.map((message, index) => ({
            conversationId,
            role: message.role,
            content: message.content,
            toolCalls: message.toolCalls ?? null,
            toolCallId: message.toolCallId ?? null,
            toolName: message.name ?? null,
            promptTokens: message.usage?.promptTokens ?? null,
            completionTokens: message.usage?.completionTokens ?? null,
            totalTokens: message.usage?.totalTokens ?? null,
            reasoningContent: message.reasoningContent ?? null,
            cacheHitTokens: message.usage?.cacheHitTokens ?? null,
            cacheMissTokens: message.usage?.cacheMissTokens ?? null,
            reasoningTokens: message.usage?.reasoningTokens ?? null,
            model: message.model ?? null,
            // WO-492/WO-493 (SDD-040): written here, in the message's own INSERT, because `agent_messages`
            // is append-only for the app. The finish reason rides the turn's *last* message.
            toolOk: message.toolOk ?? null,
            finishReason: index === pending.length - 1 ? finishReason : null,
          })),
        );
        saved += pending.length;
      };
      // Mid-turn a failed save is only logged: the next one, or the last, writes it.
      const checkpoint = async (produced: readonly AgentTranscriptMessage[]) => {
        await persist(produced, null).catch((error: unknown) => req.log.warn({ conversationId, ...safeErrorFields(error) }, 'the agent transcript could not be saved yet'));
      };
      /** A turn the shutdown cut was not stopped by the person. */
      const ending = (reason: AgentLoopFinishReason): AgentLoopFinishReason => (reason === 'aborted' && controller.signal.reason === RESTART ? 'interrupted' : reason);

      const loop = runAgentLoop({ llmClient, tools, toolCtx, messages, model, maxTokensPerTurn: reservationTokens, signal: controller.signal, verification, spentElsewhere: side.tokens, log: req.log, checkpoint,
        maxCompletionTokensPerCall: DEEPSEEK_MAX_OUTPUT_TOKENS, maxContinuations: MAX_CONTINUATIONS, continueInstruction: CHAT_CONTINUE_INSTRUCTION });

      let newMessages: AgentTranscriptMessage[] = [];
      // WO-493: persisted on the turn's last message. `'error'` is the right default for the catch below.
      let finishReason: AgentLoopFinishReason = 'error';
      // The whole reservation stands if the loop never gets to say what it spent.
      let actualTokens = reservationTokens;
      try {
        let step = await loop.next();
        const drain = () => {
          for (const event of turn.drainEvents?.() ?? []) sendSseEvent(reply.raw, event);
        };
        // The loop answers `stop` after a provider's error: how the turn ended has to remember it.
        let failed = false;
        const close = (reason: AgentLoopFinishReason) => {
          for (const event of turn.closingEvents?.(reason) ?? []) sendSseEvent(reply.raw, event);
        };
        while (!step.done) {
          // Nothing is said after `done`: what was queued on the way to it goes first.
          if (step.value.type === 'done') {
            drain();
            close(failed ? 'error' : ending(step.value.finishReason));
          }
          failed ||= step.value.type === 'error';
          sendSseEvent(reply.raw, step.value.type === 'done' ? { ...step.value, finishReason: ending(step.value.finishReason) } : step.value);
          drain();
          step = await loop.next();
        }
        newMessages = step.value.newMessages;
        finishReason = ending(step.value.finishReason);
        actualTokens = step.value.chargedTokens;
        // The finish reason rides on a message: stopped before there was one, an empty one carries it.
        if ((finishReason === 'aborted' || finishReason === 'interrupted') && newMessages.length === 0) newMessages = [{ role: 'assistant', content: '' }];
      } catch (error: unknown) {
        req.log.error({ err: error }, 'agent loop failed unexpectedly');
        for (const event of turn.closingEvents?.('error') ?? []) sendSseEvent(reply.raw, event);
        sendSseEvent(reply.raw, { type: 'error', code: 'llm_error', message: 'El agente tuvo un problema inesperado. Probá de nuevo.' } satisfies AgentLoopEvent);
      }

      await reconcileAgentTokens(pool, orgId, reservationTokens, actualTokens, usageDate, 'chat', sumTokenBreakdown([...newMessages.map((message) => message.usage), ...side.usages()]));

      // The reply is already hijacked: a failed save has to be said on the stream, which must still end.
      try {
        await persist(newMessages, finishReason);
        await tenantDb.agent.conversations.touch(conversationId);
      } catch (error: unknown) {
        // Never the error itself: a failed insert carries the messages and the reasoning as its parameters.
        req.log.error({ conversationId, ...safeErrorFields(error) }, 'the agent transcript could not be saved');
        sendSseEvent(reply.raw, { type: 'error', code: 'transcript_not_saved', message: 'No se pudo guardar este turno.' } satisfies AgentLoopEvent);
      }

      reply.raw.end();
    } finally {
      if (heartbeat) clearInterval(heartbeat);
      activeTurns.delete(userId);
      agentStreamRevocationHub?.unregister(userId, controller);
      finished();
    }
  }

  return { run, stop, busy: () => activeTurns.size > 0, drain };
}

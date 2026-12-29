/**
 * Agent orchestration loop (SDD-009 §Diseño: "Bucle: máximo 8 iteraciones de tools, tope de tokens por
 * turno, historial reenviado acotado, cancelable"; WO-171): send messages -> model responds (text and/or
 * tool calls) -> execute tool calls -> feed results back -> repeat, until the model stops requesting
 * tools, the iteration cap is hit, the per-turn token budget runs out, or the caller aborts.
 *
 * Two different "history" concepts, on purpose (SDD-009 "historial reenviado acotado"):
 * - `history` (this module's own local variable) is the *complete* record of every message this turn
 *   produced — every caller (WO-172's endpoint) persists all of it via `@prdm/db`'s `agent_messages`.
 * - What's actually *resent* to `LlmClient.streamChat` on each iteration is `boundMessagesForResend(...)`
 *   — the system message plus only the most recent `maxHistoryMessages` entries — so a long-running,
 *   many-tool-call turn never re-transmits (and re-bills tokens for) its own entire prior transcript on
 *   every single iteration.
 *
 * Abort: `signal` is threaded into every `streamChat` call and checked between iterations and before each
 * tool call — a client disconnecting mid-stream (WO-172 ties this to the Fastify request's own abort
 * signal) stops the loop at the next check point rather than leaking a runaway background completion or
 * continuing to execute already-requested tool calls.
 */
import { elideOldToolResults } from './context-window.js';
import type { AgentToolContext } from './tools/context.js';
import { buildToolDefinitions, executeAgentTool, type AgentTool } from './tools/index.js';
import { buildFencedToolResultMessage } from './fence.js';
import { trackVerification, type TurnVerification } from './verify-turn.js';
import type { LlmClient, LlmEvent, LlmMessage, LlmReasoningEffort, LlmToolCall, LlmUsage, StreamChatInput } from './llm-client.js';
import { MAX_IMAGE_TOKENS } from './llm-client.js';
import { stackFrames } from './redacting-logger.js';
import { safeErrorFields } from './safe-error.js';
import { summarizeWrittenContent } from './written-content.js';

export const DEFAULT_MAX_ITERATIONS = 8;

/**
 * WO-486 (SDD-039/PRD-020): the turn's ceiling on *total* tokens (prompt + completion), and what the
 * quota reserves.
 *
 * Was 8_000, which measurement showed allowed only 2–3 of the 8 iterations this module declares: each
 * iteration resends the whole bounded history, so the same prompt text is charged again every time
 * (measured on a real turn: iteration 1 = 4_840 prompt + 44 completion, iteration 2 = 5_343 + 1_244,
 * cumulative 11_471 against a 8_000 ceiling). A turn that needed several tools ran out *before* writing
 * its answer, which is what a user saw as three empty bubbles and no reply.
 *
 * Sized so the declared iteration cap is real rather than decorative. It stays a genuine ceiling, and
 * the quota still reconciles down to actual usage the moment the turn ends, so the effect on a day's
 * capacity is what was really spent, not what was reserved.
 *
 * WO-512 (SDD-044/FB-024): raised again, from 32_000, after measuring a real turn that read two
 * `get_feature_branch` results of ~20 KB each (the tool-output cap) plus a 7 KB `get_node` — roughly
 * 12k tokens of context — and ran out *after reading well*, without getting to write its answer.
 *
 * The instinct was to shrink what the tools return. That was rejected on product grounds: it trades
 * quality for speed, and the agent would answer faster and worse. So the ceiling is derived from the
 * worst case instead — an iteration that resends a history holding a couple of capped tool results
 * costs on the order of 20k tokens, and the loop declares {@link DEFAULT_MAX_ITERATIONS} of them.
 */
export const DEFAULT_MAX_TOKENS_PER_TURN = 160_000;

/**
 * WO-486: the provider's own `max_tokens`, i.e. a cap on *generation* only.
 *
 * Deliberately a separate constant and deliberately fixed. It used to be the turn's remaining budget,
 * which meant the agent's room to write shrank as its own conversation grew — and on a late iteration it
 * became small enough to truncate a 12_880-character `propose_edit` argument mid-JSON, which the tool
 * dispatcher then rejected as `invalid_arguments`. Large enough to write a whole document body in one
 * call, because that is exactly the call that was being cut in half.
 *
 * It is also the floor under a caller's higher cap: see `maxCompletionTokensPerCall`.
 */
export const DEFAULT_MAX_COMPLETION_TOKENS_PER_CALL = 8_000;

/**
 * WO-488: once fewer than this many tokens of the turn's budget remain, the loop stops offering tools and
 * spends what is left on one final, tool-free answer.
 *
 * WO-513 (SDD-044): sized for the *worst* last prompt, not a light one. At 10_000 it assumed a resent
 * history of ~5–6k tokens; a history carrying capped tool results is several times that, so the loop
 * decided too late and walked into an iteration it could not pay for. Covers a worst-case prompt plus
 * enough room to actually say something.
 */
export const FINAL_ANSWER_HEADROOM_TOKENS = 40_000;

/**
 * WO-488: generation cap for that final, tool-free call.
 *
 * WO-523 (SDD-046): raised from 2_000 once it was verified that this account's model reasons inside the
 * completion budget — `reasoning_content` consumes `max_tokens` while emitting nothing readable. At
 * 2_000 the model spent the lot thinking and returned `finish_reason: length` with an empty answer, so
 * the turn that this whole mechanism exists to rescue ended silent anyway. Sized so there is room to
 * think *and* to speak.
 */
export const FINAL_ANSWER_MAX_COMPLETION_TOKENS = 16_000;

/** WO-509 (SDD-043/FB-024): what the final call actually asks for. See `finalAnswer` for why the
 * instruction has to be explicit rather than implied by an empty tool list. */
export const FINAL_ANSWER_INSTRUCTION =
  'No quedan herramientas disponibles en este turno: no intentes llamar ninguna, en ninguna forma. Respondé ahora, con lo que ya averiguaste, y decí explícitamente qué quedó sin verificar.';

export const DEFAULT_MAX_HISTORY_MESSAGES = 40;

/** A chat turn's continuation: what it writes goes in tool calls that have to fit in one answer. */
export const CHAT_CONTINUE_INSTRUCTION =
  'Tu respuesta anterior se cortó por el límite de salida y la llamada cortada no se ejecutó. Seguí donde quedaste, sin repetir lo ya hecho, y partí el cambio en llamadas más chicas. Con edit_draft: una sección por llamada, nombrándola con "section" en lugar de citar su texto.';

/** WO-932: what a turn that may continue is told after the output limit cut it. */
export const CONTINUE_INSTRUCTION =
  'Tu respuesta anterior se cortó por el límite de salida. Seguí donde quedaste, sin repetir lo ya hecho, y escribí los archivos en partes más chicas.';

/**
 * WO-521 (SDD-046/FB-025): the resend window, measured in tokens rather than messages.
 *
 * Counting messages bounds nothing: measured on a real turn, 40 messages were anywhere from 4k to 60k
 * tokens depending on what the tools returned, and the prompt grew 2k → 4k → 22k → 31k → 35k → 40k as
 * results piled up and were resent whole each iteration. 75_000 is the product owner's number.
 */
export const DEFAULT_MAX_HISTORY_TOKENS = 75_000;

/** WO-521: bytes per token, deliberately pessimistic. A real tokenizer would be a heavy dependency for
 * a decision that only needs the right order of magnitude, and erring low means the window comes out
 * smaller than the budget rather than larger — the safe direction. */
const ESTIMATED_BYTES_PER_TOKEN = 3;

/** WO-521: rough token cost of a message, counting the content plus the tool-call arguments that ride
 * along on an assistant turn. */
export function estimateTokens(message: LlmMessage): number {
  const toolCallBytes = (message.toolCalls ?? []).reduce((sum, call) => sum + call.name.length + call.argumentsJson.length, 0);
  const imageTokens = (message.images?.length ?? 0) * MAX_IMAGE_TOKENS;
  return Math.ceil((message.content.length + (message.reasoningContent?.length ?? 0) + toolCallBytes) / ESTIMATED_BYTES_PER_TOKEN) + imageTokens;
}

/**
 * WO-522 (SDD-046): a single message standing in for everything that fell outside the window.
 *
 * Dropping the overflow outright is cheaper and costs the agent what it already found out — the very
 * memory PRD-016 was about. Summarising it with a model call would buy a better summary at the price of
 * an extra call and more latency exactly when budget is scarce, so this is built from what the
 * transcript already records: what was asked, and which tools ran with what outcome.
 */
export function compactedSummary(dropped: readonly LlmMessage[]): LlmMessage | null {
  if (dropped.length === 0) return null;
  const asked = dropped.filter((m) => m.role === 'user').map((m) => m.content.trim()).filter((c) => c.length > 0);
  const toolNames = [...new Set(dropped.filter((m) => m.role === 'tool').map((m) => m.name ?? 'herramienta'))];
  const lines = [
    `[Resumen de ${dropped.length} mensajes anteriores de esta conversación, recortados por tamaño. La conversación completa sigue visible para el usuario.]`,
    ...(asked.length > 0 ? [`Lo que se pidió antes: ${asked.map((a) => `"${a.slice(0, 200)}"`).join(' | ')}`] : []),
    ...(toolNames.length > 0 ? [`Herramientas ya usadas: ${toolNames.join(', ')}. No hace falta repetirlas salvo que necesites datos nuevos.`] : []),
  ];
  return { role: 'user', content: lines.join('\n') };
}

/** WO-470 (SDD-035): `'error'` is how the loop reports that it fell over. It used to *throw*, which threw
 * away every message the turn had already produced along with it — the caller could only persist what the
 * generator returned, and a generator that throws returns nothing. */
/** `'awaiting_user'` (ADR-012 D5): a terminal tool left something for the person to answer. */
/** `'interrupted'`: a shutdown cut the turn; the loop itself only ever says `'aborted'`. */
export type AgentLoopFinishReason = 'stop' | 'max_iterations' | 'token_budget_exceeded' | 'aborted' | 'interrupted' | 'error' | 'truncated' | 'awaiting_user';

export type AgentLoopEvent =
  | { type: 'message_start' }
  | { type: 'token'; text: string }
  | { type: 'tool_call'; toolCall: LlmToolCall }
  /** `skipped`: queued behind a terminal tool and never run — not a failure. */
  | { type: 'tool_result'; toolCall: LlmToolCall; resultJson: string; ok: boolean; skipped?: true }
  | { type: 'usage'; promptTokens: number; completionTokens: number; totalTokens: number }
  /** WO-524 (SDD-046): forwarded so the panel can keep saying "Pensando" honestly during a long
   * think, instead of showing a turn that looks stalled. Volume only, never the reasoning text. */
  | { type: 'reasoning'; chars: number }
  | { type: 'done'; finishReason: AgentLoopFinishReason }
  /** WO-491 (SDD-040/PRD-020): emitted by the endpoint, not by this loop -- keeping a stream alive is a
   * property of the transport, not of the reasoning. Carries `elapsedMs` because a bare keepalive can
   * mask a real hang: a model that never answers would look "working" forever, and the elapsed time is
   * what lets an abnormal wait be recognised as one. */
  | { type: 'heartbeat'; elapsedMs: number }
  | { type: 'error'; code: string; message: string };

/** A message as returned in `RunAgentLoopResult.newMessages` — a superset of `LlmMessage` with
 * persistence-only metadata (WO-172 stores this in `agent_messages`'s `model`/`*_tokens` columns) that
 * the wire protocol to the provider itself has no use for; passing one of these back into `messages`
 * on a later call is still valid (the extra fields are simply ignored by `LlmClient` implementations). */
export interface AgentTranscriptMessage extends LlmMessage {
  model?: string;
  usage?: LlmUsage;
  /** WO-492 (SDD-040/PRD-020): only on a `role: 'tool'` message — whether that tool call succeeded.
   * Carried here so the caller can persist it in the same INSERT as the message; `executeAgentTool`
   * never rejects, so without this bit a failure is indistinguishable from a success once the wire
   * event is gone. */
  toolOk?: boolean;
}

export interface RunAgentLoopInput {
  /** Where a turn that falls over is recorded: the client only reads a generic message. */
  log?: { error: (fields: object, message: string) => void };
  llmClient: LlmClient;
  tools: readonly AgentTool[];
  toolCtx: AgentToolContext;
  /** Stamped onto every assistant message in `newMessages` (SDD-009 §Persistencia: `agent_messages`
   * records which model produced each turn) — purely descriptive, never sent to the provider itself. */
  model?: string;
  /** Every message so far, including the leading `system` message — this turn's new `user` message must
   * already be the last entry (the caller, WO-172, appends it before calling this). */
  messages: readonly LlmMessage[];
  maxIterations?: number;
  /** Ceiling on the turn's *total* (prompt + completion) tokens — see {@link DEFAULT_MAX_TOKENS_PER_TURN}. */
  maxTokensPerTurn?: number;
  /** WO-486: the provider's `max_tokens`, a *generation*-only cap. What exceeds
   * {@link DEFAULT_MAX_COMPLETION_TOKENS_PER_CALL} is only offered while the turn's budget can pay for it. */
  maxCompletionTokensPerCall?: number;
  maxHistoryMessages?: number;
  /** How many leading messages are resent whole however long the turn gets. */
  pinnedMessages?: number;
  /** Moves the cut of the resend window in steps of this size; without it, as little as each call needs. */
  resendStep?: ResendStep;
  /** Told once, while tools are still offered, when less than `below` tokens of the turn's budget remain. */
  wrapUp?: { below: number; content: string };
  /** WO-932: how many times an answer cut by the output limit is asked to go on. 0: it ends `truncated`. */
  maxContinuations?: number;
  /** What a cut answer is told. Default: {@link CONTINUE_INSTRUCTION}, which speaks of files. */
  continueInstruction?: string;
  signal?: AbortSignal;
  /** Told what the turn has produced so far, before a tool runs and after each one, so it can be saved while
   * the turn goes on. Must not throw. */
  checkpoint?: (newMessages: readonly AgentTranscriptMessage[]) => Promise<void>;
  /** WO-1111: what this turn's sub-turns have spent so far; it comes out of the turn's budget and is charged. */
  spentElsewhere?: () => number;
  /** ADR-015 H1: applied to every model call of the turn. */
  reasoningEffort?: LlmReasoningEffort;
  /** WO-975: run after a write the model did not check itself. */
  verification?: TurnVerification;
}

export interface RunAgentLoopResult {
  /** Every message this turn produced (assistant turns and tool results) — `input.messages` plus these,
   * in order, is the complete transcript the caller persists. */
  newMessages: AgentTranscriptMessage[];
  finishReason: AgentLoopFinishReason;
  /** What the turn owes the quota: every model call, whether or not it ended well. */
  chargedTokens: number;
}

export interface TokenMeter {
  total: number;
}

/** What a client is told about these events: the reasoning's volume and the three token totals, never the
 * reasoning itself (ADR-015 H1) nor the provider's breakdown. */
function clientEvent(event: Extract<LlmEvent, { type: 'reasoning' | 'usage' }>): AgentLoopEvent {
  if (event.type === 'reasoning') return { type: 'reasoning', chars: event.chars };
  return { type: 'usage', promptTokens: event.promptTokens, completionTokens: event.completionTokens, totalTokens: event.totalTokens };
}

/**
 * Passes a model call's events through and adds its cost to `meter` however the call ends. The provider
 * reports usage last, so a call that errored or was aborted has none: it is charged an estimate of the
 * prompt sent and of whatever came back, or aborting would be a way to use the model for free.
 */
export async function* meteredStreamChat(llmClient: LlmClient, input: StreamChatInput, meter: TokenMeter): AsyncGenerator<LlmEvent> {
  let reportedTokens: number | undefined;
  let outputBytes = 0;
  try {
    for await (const event of llmClient.streamChat(input)) {
      if (event.type === 'usage') reportedTokens = event.totalTokens;
      else if (event.type === 'token') outputBytes += event.text.length;
      else if (event.type === 'reasoning') outputBytes += event.chars;
      else if (event.type === 'tool_call') outputBytes += event.toolCall.name.length + event.toolCall.argumentsJson.length;
      yield event;
    }
  } finally {
    if (reportedTokens !== undefined) {
      meter.total += reportedTokens;
    } else {
      const promptTokens = input.messages.reduce((sum, message) => sum + estimateTokens(message), 0);
      meter.total += promptTokens + Math.ceil((JSON.stringify(input.tools).length + outputBytes) / ESTIMATED_BYTES_PER_TOKEN);
    }
  }
}

export interface MeteredLlmClient {
  llmClient: LlmClient;
  /** Every call so far, ended well or not. */
  tokens(): number;
  usages(): readonly LlmUsage[];
}

/** WO-1111: a client for sub-turns, whose calls are charged like the loop's own. */
export function meteredLlmClient(llmClient: LlmClient): MeteredLlmClient {
  const meter: TokenMeter = { total: 0 };
  const usages: LlmUsage[] = [];
  return {
    llmClient: {
      capabilities: llmClient.capabilities,
      async *streamChat(input) {
        for await (const event of meteredStreamChat(llmClient, input, meter)) {
          if (event.type === 'usage') usages.push(event);
          yield event;
        }
      },
    },
    tokens: () => meter.total,
    usages: () => usages,
  };
}

/**
 * SDD-009 "historial reenviado acotado": the system message (if present, always first) is always kept —
 * losing the agent's own instructions is never an acceptable way to shrink a turn — plus only the most
 * recent entries. A turn with a short history is returned unchanged.
 *
 * WO-504 (SDD-042/FB-023): the cut is aligned to turn boundaries. It used to slice at exactly
 * `maxMessages`, which says nothing about whether the resulting list is *valid*: a `tool` message
 * answers an `assistant` that carries the matching `tool_calls`, so a cut landing between them leaves an
 * orphan the provider rejects outright —
 * `Messages with role 'tool' must be a response to a preceding message with 'tool_calls'`.
 *
 * That turned every conversation past `maxMessages` into a permanently broken one: each later turn cut
 * the same way and failed the same way, surfacing only as the client's fixed "temporarily unavailable".
 * Reproduced on a real 42-message conversation before this fix.
 *
 * The cut moves *backwards* to the first message that stands on its own. Backwards, not forwards,
 * because forwards would drop a whole turn that fits perfectly well; backwards includes one or two
 * messages more than the budget and is always valid. The overshoot is a couple of messages, never a turn.
 */
export function boundMessagesForResend(messages: readonly LlmMessage[], maxMessages: number, maxTokens: number = DEFAULT_MAX_HISTORY_TOKENS, step?: ResendStep): LlmMessage[] {
  const hasLeadingSystemMessage = messages[0]?.role === 'system';
  const system = hasLeadingSystemMessage ? messages[0]! : null;
  const rest = hasLeadingSystemMessage ? messages.slice(1) : [...messages];

  // WO-521: two independent caps. The message count keeps a long chat of short turns bounded; the token
  // budget is what actually protects the call, because one tool result can outweigh thirty messages.
  // The system message occupies one of the `maxMessages` slots, as it always did.
  const tailBudget = system ? maxMessages - 1 : maxMessages;
  let start = rest.length > tailBudget ? alignedStart(rest, rest.length - tailBudget) : 0;

  let budget = maxTokens - (system ? estimateTokens(system) : 0);
  let tokensFromStart = rest.slice(start).reduce((sum, message) => sum + estimateTokens(message), 0);
  while (start < rest.length && tokensFromStart > budget) {
    tokensFromStart -= estimateTokens(rest[start]!);
    start += 1;
  }
  // Re-align after trimming by size: the size cut is just as capable of landing mid-turn as the count
  // cut was, and an orphaned `tool` is rejected outright by the provider (FB-023).
  start = alignedStart(rest, step && start > 0 ? steppedStart(rest, start, budget, tailBudget, step) : start);

  if (start === 0) return system ? [system, ...rest] : [...rest];

  // WO-522: what fell outside is summarised rather than silently lost.
  const summary = compactedSummary(rest.slice(0, start));
  const kept = rest.slice(start);
  return [...(system ? [system] : []), ...(summary ? [summary] : []), ...kept];
}

/** How far the cut of the resend window moves at a time. */
export interface ResendStep {
  tokens: number;
  messages: number;
}

/**
 * The provider caches the longest prefix it has seen. A cut that moves with every call changes what follows
 * the pinned messages every time, so all of it is paid for again; moved in steps, it stays put for several.
 * Never past the last turn that asked for tools.
 */
function steppedStart(rest: readonly LlmMessage[], start: number, budget: number, maxMessages: number, step: ResendStep): number {
  const inSteps = (over: number, size: number) => Math.ceil(Math.max(0, over) / size) * size;
  const sizes = rest.map(estimateTokens);
  const dropped = inSteps(sizes.reduce((sum, size) => sum + size, 0) - budget, step.tokens);
  let byTokens = 0;
  for (let gone = 0; byTokens < rest.length && gone < dropped; byTokens += 1) gone += sizes[byTokens]!;
  const wanted = Math.max(start, byTokens, inSteps(rest.length - maxMessages, step.messages));
  const last = rest.findLastIndex((message) => message.role === 'assistant');
  return Math.max(start, Math.min(wanted, last === -1 ? rest.length - 1 : last));
}

/** The resend window after elision, with the first `pinned` messages kept out of the cut. */
function resendWindow(history: readonly LlmMessage[], maxMessages: number, pinned = 0, step?: ResendStep): LlmMessage[] {
  const elided = elideOldToolResults(summarizeWrittenContent(history));
  const head = elided.slice(0, pinned);
  const headTokens = head.reduce((sum, message) => sum + estimateTokens(message), 0);
  return [...head, ...boundMessagesForResend(elided.slice(pinned), maxMessages - head.length, DEFAULT_MAX_HISTORY_TOKENS - headTokens, step)];
}

/** The first index at or before `start` whose message does not depend on an earlier one. A `tool` always
 * does (it answers a specific `tool_call`); a `user` or `assistant` never does. Returns 0 rather than
 * scanning past the beginning. */
function alignedStart(messages: readonly LlmMessage[], start: number): number {
  let index = Math.max(0, start);
  while (index > 0 && messages[index]?.role === 'tool') index -= 1;
  return index;
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/**
 * WO-470 (SDD-035/PRD-016): appends a result for every tool call this turn requested but never answered,
 * so the transcript the caller persists can never contain an `assistant` with `tool_calls` whose results
 * are missing. That sequence is invalid on every OpenAI-compatible provider, and since the transcript is
 * replayed as history on the *next* turn, one interrupted turn would otherwise poison the conversation
 * permanently — a real failure mode, because the abort check between `assistant` and its tool results is
 * exactly where a client disconnect lands.
 *
 * Synthesised results are fenced like any other tool result: they are data the model reads, not something
 * it should mistake for an instruction, and they say plainly that the call never ran.
 */
export function sealUnansweredToolCalls(newMessages: AgentTranscriptMessage[]): AgentTranscriptMessage[] {
  const answered = new Set(newMessages.filter((message) => message.role === 'tool' && message.toolCallId).map((message) => message.toolCallId));
  const unanswered = newMessages.flatMap((message) => (message.role === 'assistant' ? (message.toolCalls ?? []) : [])).filter((call) => !answered.has(call.id));
  if (unanswered.length === 0) return newMessages;
  return [
    ...newMessages,
    ...unanswered.map((call) => ({
      ...buildFencedToolResultMessage(call, JSON.stringify({ error: 'interrupted', message: 'the turn ended before this tool call ran' })),
      // A call that never ran did not succeed: it must read back as a failure, not as a blank.
      toolOk: false,
    })),
  ];
}

/**
 * A saved history where a kill left calls with no result: each gets one in its place, saying it is unknown
 * whether it ran, so the provider accepts the history and the model checks before writing again.
 */
export function sealReplayedHistory(messages: readonly LlmMessage[]): LlmMessage[] {
  const unknown = JSON.stringify({ error: 'interrupted', message: 'the server stopped before the result of this call was saved: it may or may not have been applied. Read the current state before repeating it' });
  const sealed: LlmMessage[] = [];
  let unanswered: LlmToolCall[] = [];
  const seal = () => {
    sealed.push(...unanswered.map((call) => buildFencedToolResultMessage(call, unknown)));
    unanswered = [];
  };
  for (const message of messages) {
    if (message.role !== 'tool') seal();
    else unanswered = unanswered.filter((call) => call.id !== message.toolCallId);
    sealed.push(message);
    if (message.role === 'assistant') unanswered = [...(message.toolCalls ?? [])];
  }
  seal();
  return sealed;
}

/**
 * WO-471 (SDD-035/PRD-016): the protocol invariant every OpenAI-compatible provider enforces on the
 * message list, stated as a check rather than left implicit — a `tool` message must follow the
 * `assistant` that emitted its `tool_call_id`, and every emitted `tool_call_id` must have a result.
 *
 * Worth checking explicitly because it is exactly what the `created_at` ordering bug broke: the
 * transcript was persisted correctly and then *read back* in an order that violated this, so nothing in
 * the write path could have caught it. Returns a human-readable issue per violation, empty when valid.
 */
export function toolCallSequenceIssues(messages: readonly LlmMessage[]): string[] {
  const issues: string[] = [];
  const emitted = new Set<string>();
  const answered = new Set<string>();

  for (const message of messages) {
    if (message.role === 'assistant') {
      for (const call of message.toolCalls ?? []) emitted.add(call.id);
      continue;
    }
    if (message.role !== 'tool') continue;
    const id = message.toolCallId;
    if (id === undefined) {
      issues.push('a tool message carries no toolCallId');
    } else if (!emitted.has(id)) {
      issues.push(`tool result ${id} appears before the assistant message that requested it`);
    } else if (answered.has(id)) {
      issues.push(`tool call ${id} has more than one result`);
    } else {
      answered.add(id);
    }
  }

  for (const id of emitted) if (!answered.has(id)) issues.push(`tool call ${id} was requested but never answered`);
  return issues;
}

export async function* runAgentLoop(input: RunAgentLoopInput): AsyncGenerator<AgentLoopEvent, RunAgentLoopResult> {
  yield { type: 'message_start' };

  const newMessages: AgentTranscriptMessage[] = [];
  const meter: TokenMeter = { total: 0 };
  let finishReason: AgentLoopFinishReason;
  try {
    finishReason = yield* runIterations(input, newMessages, meter);
  } catch (error: unknown) {
    // Never rethrown: the caller can only persist what this generator *returns*, so throwing here is the
    // same as discarding the turn. It becomes a `done` with `finishReason: 'error'` like any other ending.
    // The exception stays server-side, and without its message: that can carry what was being written.
    input.log?.error({ ...safeErrorFields(error), stack: stackFrames((error as Error | null)?.stack) }, 'agent loop failed');
    yield { type: 'error', code: 'loop_failed', message: 'El agente tuvo un problema inesperado. Probá de nuevo.' };
    finishReason = 'error';
  }

  const sealed = sealUnansweredToolCalls(newMessages);
  yield { type: 'done', finishReason };
  return { newMessages: sealed, finishReason, chargedTokens: meter.total + (input.spentElsewhere?.() ?? 0) };
}

/** The loop proper. Returns the reason it stopped; `runAgentLoop` owns emitting `done` and sealing, so
 * that every ending -- including the ones that used to be a `throw` -- goes through one place. */
async function* runIterations(input: RunAgentLoopInput, newMessages: AgentTranscriptMessage[], meter: TokenMeter): AsyncGenerator<AgentLoopEvent, AgentLoopFinishReason> {
  const {
    llmClient,
    tools,
    toolCtx,
    messages: initialMessages,
    maxIterations = DEFAULT_MAX_ITERATIONS,
    maxTokensPerTurn = DEFAULT_MAX_TOKENS_PER_TURN,
    maxCompletionTokensPerCall = DEFAULT_MAX_COMPLETION_TOKENS_PER_CALL,
    maxHistoryMessages = DEFAULT_MAX_HISTORY_MESSAGES,
    model,
    signal,
    reasoningEffort,
  } = input;

  const history: LlmMessage[] = [...initialMessages];
  let tokensUsedThisTurn = 0;
  let continuations = 0;
  let wrappingUp = false;
  const toolDefinitions = buildToolDefinitions(tools);
  const tracker = trackVerification(input.verification);

  for (let iteration = 0; iteration < maxIterations; iteration += 1) {
    if (isAborted(signal)) return 'aborted';

    // WO-488: when what is left can no longer fund another tool-using iteration, spend it on one final
    // tool-free answer instead of stopping mid-work. Cutting out here is what produced a turn of three
    // empty assistant bubbles and no reply.
    if (maxTokensPerTurn - tokensUsedThisTurn - (input.spentElsewhere?.() ?? 0) < FINAL_ANSWER_HEADROOM_TOKENS) {
      return yield* finalAnswer(input, history, newMessages, meter);
    }

    // Said before the tools go, so what is half made can still be finished.
    if (!wrappingUp && input.wrapUp && maxTokensPerTurn - tokensUsedThisTurn - (input.spentElsewhere?.() ?? 0) < input.wrapUp.below) {
      wrappingUp = true;
      history.push({ role: 'user', content: input.wrapUp.content });
    }

    let assistantText = '';
    const toolCalls: LlmToolCall[] = [];
    let modelFinishReason: string | undefined;
    let sawError = false;
    let iterationUsage: LlmUsage | undefined;
    let reasoningContent = '';

    const resendMessages = resendWindow(history, maxHistoryMessages, input.pinnedMessages, input.resendStep);
    // WO-486: the room to write never shrinks below the default as the turn's own history grows.
    const promptTokens = resendMessages.reduce((sum, message) => sum + estimateTokens(message), Math.ceil(JSON.stringify(toolDefinitions).length / ESTIMATED_BYTES_PER_TOKEN));
    const budgetLeft = maxTokensPerTurn - tokensUsedThisTurn - (input.spentElsewhere?.() ?? 0) - promptTokens;
    const maxTokens = Math.min(maxCompletionTokensPerCall, Math.max(DEFAULT_MAX_COMPLETION_TOKENS_PER_CALL, budgetLeft));
    for await (const event of meteredStreamChat(llmClient, { messages: resendMessages, tools: toolDefinitions, maxTokens, signal, reasoningEffort }, meter)) {
      if (event.type === 'token') {
        assistantText += event.text;
        yield event;
      } else if (event.type === 'tool_call') {
        toolCalls.push(event.toolCall);
        yield event;
      } else if (event.type === 'reasoning') {
        reasoningContent += event.text ?? '';
        yield clientEvent(event);
      } else if (event.type === 'usage') {
        tokensUsedThisTurn += event.totalTokens;
        const { type: _type, ...usage } = event;
        iterationUsage = usage;
        yield clientEvent(event);
      } else if (event.type === 'error') {
        sawError = true;
        yield event;
      } else if (event.type === 'done') {
        modelFinishReason = event.finishReason;
      }
    }

    if (sawError) return 'stop';
    if (modelFinishReason === 'aborted' || isAborted(signal)) {
      // What the person already read is part of the conversation. A half-made tool call is not.
      if (assistantText) newMessages.push({ role: 'assistant', content: assistantText, ...(model ? { model } : {}) });
      return 'aborted';
    }

    const assistantMessage: AgentTranscriptMessage = {
      role: 'assistant',
      content: assistantText,
      ...(reasoningContent ? { reasoningContent } : {}),
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
      ...(model ? { model } : {}),
      ...(iterationUsage ? { usage: iterationUsage } : {}),
    };
    const cut = modelFinishReason === 'length';
    const goesOn = cut && continuations < (input.maxContinuations ?? 0);
    // An answer that was all reasoning leaves nothing to keep or to resend.
    if (!goesOn || assistantText || toolCalls.length > 0) {
      // A cut argument is not JSON, and a provider refuses to be sent it back, now or on a later turn.
      const kept = cut && toolCalls.length > 0 ? { ...assistantMessage, toolCalls: toolCalls.map(withValidArguments) } : assistantMessage;
      history.push(kept);
      newMessages.push(kept);
    }

    if (cut) {
      for (const toolCall of toolCalls) {
        const resultJson = JSON.stringify({ error: 'output_cut', message: 'the answer was cut by the output limit; this call was not run' });
        yield { type: 'tool_result', toolCall, resultJson, ok: false };
        const message = { ...buildFencedToolResultMessage(toolCall, resultJson), toolOk: false };
        history.push(message);
        newMessages.push(message);
      }
    }

    if (cut) await input.checkpoint?.(newMessages);
    if (goesOn) {
      continuations += 1;
      history.push({ role: 'user', content: input.continueInstruction ?? CONTINUE_INSTRUCTION });
      continue;
    }

    // WO-489: `'length'` means the provider cut the model off mid-sentence (or mid-tool-argument).
    // Collapsing it into `'stop'` reported a truncated answer as a complete one, and gave the panel no
    // way to say so.
    if (cut) return 'truncated';
    if (toolCalls.length === 0 || modelFinishReason !== 'tool_calls') return 'stop';

    // Saved before anything runs: after a kill, the history still says what was asked for.
    await input.checkpoint?.(newMessages);
    for (const [index, toolCall] of toolCalls.entries()) {
      // An abort landing here leaves `assistantMessage`'s tool_calls unanswered; `sealUnansweredToolCalls`
      // is what keeps that from reaching the provider as an invalid history next turn.
      if (isAborted(signal)) return 'aborted';

      const result = await executeAgentTool(toolCtx, tools, toolCall.name, toolCall.argumentsJson);
      yield { type: 'tool_result', toolCall, resultJson: result.resultJson, ok: result.ok };

      const toolResultMessage = buildFencedToolResultMessage(toolCall, result.resultJson);
      history.push(result.ok ? toolResultMessage : { ...toolResultMessage, toolOk: false } as LlmMessage);
      newMessages.push({ ...toolResultMessage, toolOk: result.ok });
      tracker.record({ name: toolCall.name, writes: tools.some((tool) => tool.name === toolCall.name && tool.writes === true), ok: result.ok });

      if (result.terminal) {
        await tracker.verify();
        yield* skipToolCalls(toolCalls.slice(index + 1), newMessages);
        return 'awaiting_user';
      }
      await input.checkpoint?.(newMessages);
    }

    // Told to the model before its next call, and never persisted: the person did not say it.
    const note = await tracker.verify();
    if (note) history.push(note);
    const findings = await tracker.review(signal);
    if (findings) history.push(findings);
  }

  return 'max_iterations';
}

export function withValidArguments(call: LlmToolCall): LlmToolCall {
  try {
    JSON.parse(call.argumentsJson);
    return call;
  } catch {
    return { ...call, argumentsJson: '{}' };
  }
}

/** Answers the calls left behind a terminal tool, which the protocol requires, without running them.
 * No `toolOk` on the message: they did not fail, so no surface should show them as failures. */
function* skipToolCalls(toolCalls: readonly LlmToolCall[], newMessages: AgentTranscriptMessage[]): Generator<AgentLoopEvent, void> {
  for (const toolCall of toolCalls) {
    const resultJson = JSON.stringify({ skipped: true, message: 'not run: the turn is waiting for the person to answer' });
    newMessages.push(buildFencedToolResultMessage(toolCall, resultJson));
    yield { type: 'tool_result', toolCall, resultJson, ok: true, skipped: true };
  }
}

/**
 * WO-488 (SDD-039/PRD-020): the turn's last word. Called when the budget can no longer fund a
 * tool-using iteration — one more model call with **no tools offered**, so the model has nothing to do
 * but answer with what it already gathered.
 *
 * Offering no tools is the whole mechanism: a model that can still call something generally will, and
 * that is exactly how a turn burned its last iteration on a tool call and ended with no prose. Its
 * output is appended to `newMessages` like any other assistant turn, so it persists and seals normally.
 *
 * Deliberately tolerant: if this last call itself errors or is aborted, the turn ends with the reason
 * that applies rather than throwing away everything the turn had already produced.
 */
async function* finalAnswer(
  input: RunAgentLoopInput,
  history: readonly LlmMessage[],
  newMessages: AgentTranscriptMessage[],
  meter: TokenMeter,
): AsyncGenerator<AgentLoopEvent, AgentLoopFinishReason> {
  const { llmClient, maxHistoryMessages = DEFAULT_MAX_HISTORY_MESSAGES, model, signal, reasoningEffort } = input;

  let assistantText = '';
  let reasoningContent = '';
  let iterationUsage: LlmUsage | undefined;
  let modelFinishReason: string | undefined;
  let sawError = false;

  // WO-509 (SDD-043/FB-024): say it, do not just do it. Removing the tools silently left the model to
  // infer why, and what it inferred was "ask for the tool some other way": it wrote DeepSeek's own
  // invocation markup into `content`, which then rendered as text in the panel. An explicit instruction
  // is the difference between a model that answers and one that keeps trying to call something.
  //
  // Sent as a message of this turn, never by touching the system prompt: this is a condition of *this*
  // call, and the system prompt is deliberately stable across the whole conversation.
  const resendMessages = [
    ...resendWindow(history, maxHistoryMessages, input.pinnedMessages, input.resendStep),
    { role: 'user' as const, content: FINAL_ANSWER_INSTRUCTION },
  ];
  for await (const event of meteredStreamChat(llmClient, { messages: resendMessages, tools: [], maxTokens: FINAL_ANSWER_MAX_COMPLETION_TOKENS, signal, reasoningEffort }, meter)) {
    if (event.type === 'token') {
      assistantText += event.text;
      yield event;
    } else if (event.type === 'reasoning') {
      reasoningContent += event.text ?? '';
      yield clientEvent(event);
    } else if (event.type === 'usage') {
      const { type: _type, ...usage } = event;
      iterationUsage = usage;
      yield clientEvent(event);
    } else if (event.type === 'error') {
      sawError = true;
      yield event;
    } else if (event.type === 'done') {
      modelFinishReason = event.finishReason;
    }
    // A `tool_call` here would mean the provider ignored an empty tool list: nothing to execute, and
    // deliberately not forwarded, so the panel never shows an activity that never ran.
  }

  if (assistantText.length > 0) {
    newMessages.push({
      role: 'assistant',
      content: assistantText,
      ...(reasoningContent ? { reasoningContent } : {}),
      ...(model ? { model } : {}),
      ...(iterationUsage ? { usage: iterationUsage } : {}),
    });
  }

  if (sawError) return 'error';
  if (modelFinishReason === 'aborted' || isAborted(signal)) return 'aborted';
  if (modelFinishReason === 'length') return 'truncated';
  return 'token_budget_exceeded';
}

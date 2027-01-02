/**
 * `.../documents/:docId/agent/{messages,stop,proposals/:id/{accept,reject}}` (SDD-009, WO-172/173/174/176).
 *
 * `sendAgentMessage` can't go through `./request.ts`'s `request<T>()` (that always reads the *whole* body
 * as one JSON value) — the response is `text/event-stream`, read incrementally frame by frame as the
 * agent streams. `AgentSseEvent` mirrors `packages/server/src/agent/agent-loop.ts`'s `AgentLoopEvent`
 * wire shape exactly (duplicated rather than shared: `packages/app` never depends on `packages/server`,
 * SDD-006 §Arquitectura's one-way dependency graph).
 */
import { CONSTRUIR_TURN_HEADER } from '@prdm/contracts';
import { buildFetchInit, request } from './request.js';
import { readSseStream, streamRequestError } from './sse.js';

export interface AgentToolCallDto {
  id: string;
  name: string;
  argumentsJson: string;
}

/** Why a turn stopped. Mirrors the server's `AgentLoopFinishReason`; `'error'` (WO-470) and
 * `'truncated'` (WO-489) were added there while this mirror silently lagged behind — harmless only for
 * as long as nobody read `done`, which WO-499 now does. */
export type AgentFinishReason = 'stop' | 'max_iterations' | 'token_budget_exceeded' | 'aborted' | 'interrupted' | 'error' | 'truncated' | 'truncated_twice';

export type AgentSseEvent =
  | { type: 'message_start' }
  | { type: 'token'; text: string }
  | { type: 'tool_call'; toolCall: AgentToolCallDto }
  | { type: 'tool_result'; toolCall: AgentToolCallDto; resultJson: string; ok: boolean }
  | { type: 'usage'; promptTokens: number; completionTokens: number; totalTokens: number }
  /** WO-524: the model is reasoning. Volume only — the product decision is to show activity, never the
   * chain of thought — but knowing it is happening is what keeps "Pensando" honest during a long think
   * instead of leaving the turn looking stalled. */
  | { type: 'reasoning'; chars: number }
  | { type: 'done'; finishReason: AgentFinishReason }
  /** WO-491: the server saying "still here" while the model thinks, with how long the turn has been
   * running. The elapsed time is the server's, never a client-side stopwatch that would keep counting
   * against a server that had already died. */
  | { type: 'heartbeat'; elapsedMs: number }
  | { type: 'error'; code: string; message: string };

export interface AgentProposalEditDto {
  expectedText: string;
  occurrence: number;
  replacement: string;
}

export interface AgentProposalDto {
  id: string;
  conversationId: string;
  documentId: string;
  status: 'pending' | 'accepted' | 'rejected' | 'stale';
  summary: string;
  edits: AgentProposalEditDto[];
  /** WO-537 (SDD-050): a field's value may be a list (`tags`, `implements`, ...), not only a string. */
  fieldsSet: Record<string, string | number | boolean | string[]> | null;
  fieldsUnset: string[] | null;
  requestedBy: string;
  respondedBy: string | null;
  respondedAt: string | null;
  createdAt: string;
}

export interface AgentMessageDto {
  id: string;
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  toolCalls: AgentToolCallDto[] | null;
  toolCallId: string | null;
  toolName: string | null;
  model: string | null;
  /** WO-492: only on a `role: 'tool'` message — whether that call succeeded. */
  toolOk: boolean | null;
  /** WO-493: only on a turn's last message — how that turn ended. */
  finishReason: AgentFinishReason | null;
  createdAt: string;
}

export interface AgentConversationDto {
  conversationId: string | null;
  messages: AgentMessageDto[];
  proposals: AgentProposalDto[];
}

function agentBase(orgSlug: string, projectSlug: string, docId: string): string {
  return `/api/app/organizations/${encodeURIComponent(orgSlug)}/projects/${encodeURIComponent(projectSlug)}/documents/${encodeURIComponent(docId)}/agent`;
}

/** Streams one chat turn, invoking `onEvent` for every SSE frame as it arrives. Resolves once the stream
 * ends (normally or via `signal` aborting it) — never buffers the whole response before the caller sees
 * anything, which is the entire point of streaming the reply token by token in the UI. */
export async function sendAgentMessage(orgSlug: string, projectSlug: string, docId: string, message: string, onEvent: (event: AgentSseEvent) => void, signal?: AbortSignal, turnId?: string): Promise<void> {
  const path = `${agentBase(orgSlug, projectSlug, docId)}/messages`;
  const init = await buildFetchInit(path, { method: 'POST', body: { message } }, true);
  // `turnId` names the turn, so {@link stopAgentTurn} can stop it.
  const headers = { ...(init.headers as Record<string, string>), ...(turnId ? { [CONSTRUIR_TURN_HEADER]: turnId } : {}) };
  const response = await fetch(path, { ...init, headers, signal });

  if (!response.ok) throw await streamRequestError(response);
  await readSseStream(response, (event) => onEvent(event as AgentSseEvent));
}

/** Cuts that turn on the server and resolves once it is saved. `false`: it was not running there. */
export async function stopAgentTurn(orgSlug: string, projectSlug: string, docId: string, turnId: string): Promise<boolean> {
  return (await request<{ stopped: boolean }>(`${agentBase(orgSlug, projectSlug, docId)}/stop`, { method: 'POST', body: { turnId } })).stopped;
}

export type AcceptAgentProposalResult = { status: 'accepted'; proposal: AgentProposalDto | null; versionNo: number | null } | { status: 'stale' };

export function getAgentConversation(orgSlug: string, projectSlug: string, docId: string): Promise<AgentConversationDto> {
  return request<AgentConversationDto>(`${agentBase(orgSlug, projectSlug, docId)}/conversation`);
}

export function acceptAgentProposal(orgSlug: string, projectSlug: string, docId: string, proposalId: string): Promise<AcceptAgentProposalResult> {
  return request<AcceptAgentProposalResult>(`${agentBase(orgSlug, projectSlug, docId)}/proposals/${encodeURIComponent(proposalId)}/accept`, { method: 'POST' });
}

export function rejectAgentProposal(orgSlug: string, projectSlug: string, docId: string, proposalId: string): Promise<{ status: 'rejected'; proposal: AgentProposalDto }> {
  return request<{ status: 'rejected'; proposal: AgentProposalDto }>(`${agentBase(orgSlug, projectSlug, docId)}/proposals/${encodeURIComponent(proposalId)}/reject`, { method: 'POST' });
}

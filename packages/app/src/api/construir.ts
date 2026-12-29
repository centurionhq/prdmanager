/**
 * `.../construir/conversations` (SDD-140, WO-909). Every body and event is parsed with the contract's zod
 * schemas instead of trusted by type: the frontend and the server deploy separately.
 */
import {
  construirConversationDetailSchema,
  construirConversationListSchema,
  construirConversationSchema,
  construirDocumentEditSchema,
  construirEventSchema,
  construirJustificationOptionsSchema,
  construirPreferenceListSchema,
  construirRequirementsSchema,
  CONSTRUIR_TURN_HEADER,
  stoppedConstruirTurnSchema,
  type ConstruirCardAnswer,
  type ConstruirConversation,
  type ConstruirConversationDetail,
  type ConstruirConversationList,
  type ConstruirDocumentEdit,
  type ConstruirEvent,
  type ConstruirJustificationOptions,
  type ConstruirJustifyInput,
  type ConstruirPreferenceList,
  type ConstruirRequirements,
  type SendConstruirMessageInput,
} from '@prdm/contracts';
import { ApiClientError } from './api-client-error.js';
import { parseResponse } from './parse-response.js';
import { buildFetchInit, request } from './request.js';
import { readSseStream, streamRequestError } from './sse.js';

export type { ConstruirConversation, ConstruirConversationDetail };

export type ConstruirEventHandler = (event: ConstruirEvent) => void;

function base(orgSlug: string, projectSlug: string): string {
  return `/api/app/organizations/${encodeURIComponent(orgSlug)}/projects/${encodeURIComponent(projectSlug)}/construir/conversations`;
}

function preferencesPath(orgSlug: string, projectSlug: string): string {
  return base(orgSlug, projectSlug).replace(/conversations$/, 'preferences');
}

function conversationPath(orgSlug: string, projectSlug: string, conversationId: string): string {
  return `${base(orgSlug, projectSlug)}/${encodeURIComponent(conversationId)}`;
}

/** With `docId`, only the conversations about that document (WO-1227). */
export async function listConstruirConversations(orgSlug: string, projectSlug: string, docId?: string): Promise<ConstruirConversationList> {
  const about = docId === undefined ? '' : `?${new URLSearchParams({ docId }).toString()}`;
  return parseResponse(construirConversationListSchema, await request<unknown>(`${base(orgSlug, projectSlug)}${about}`));
}

export async function createConstruirConversation(orgSlug: string, projectSlug: string, docId?: string): Promise<ConstruirConversation> {
  const body = await request<unknown>(base(orgSlug, projectSlug), { method: 'POST', body: docId === undefined ? {} : { docId } });
  // The contract fixes the conversation, not the create envelope: accept it bare or wrapped.
  const wrapped = (body as { conversation?: unknown }).conversation;
  return parseResponse(construirConversationSchema, wrapped ?? body);
}

export async function getConstruirConversation(orgSlug: string, projectSlug: string, conversationId: string): Promise<ConstruirConversationDetail> {
  return parseResponse(construirConversationDetailSchema, await request<unknown>(conversationPath(orgSlug, projectSlug, conversationId)));
}

export async function getConstruirRequirements(orgSlug: string, projectSlug: string, conversationId: string): Promise<ConstruirRequirements> {
  const body = await request<{ requirements?: unknown }>(`${conversationPath(orgSlug, projectSlug, conversationId)}/requirements`);
  return parseResponse(construirRequirementsSchema, body.requirements);
}

export async function getConstruirJustification(orgSlug: string, projectSlug: string, conversationId: string): Promise<ConstruirJustificationOptions> {
  return parseResponse(construirJustificationOptionsSchema, await request<unknown>(`${conversationPath(orgSlug, projectSlug, conversationId)}/justification`));
}

/** What is left to publish is read again by the caller, like after any other change. */
export async function justifyConstruirDocument(orgSlug: string, projectSlug: string, conversationId: string, input: ConstruirJustifyInput): Promise<void> {
  await request<unknown>(`${conversationPath(orgSlug, projectSlug, conversationId)}/justification`, { method: 'POST', body: input });
}

/** A copy of the conversation up to one of its messages (PRD-046 R17). */
export async function forkConstruirConversation(orgSlug: string, projectSlug: string, conversationId: string, messageId: string): Promise<ConstruirConversation> {
  const body = await request<{ conversation?: unknown }>(`${conversationPath(orgSlug, projectSlug, conversationId)}/fork`, { method: 'POST', body: { messageId } });
  return parseResponse(construirConversationSchema, body.conversation);
}

/** «Deshacer» of a copy of a design (WO-963): it leaves the board. */
export async function discardDesignCopy(orgSlug: string, projectSlug: string, conversationId: string, designId: string): Promise<void> {
  await request<unknown>(`${conversationPath(orgSlug, projectSlug, conversationId)}/designs/${encodeURIComponent(designId)}/discard-copy`, { method: 'POST', body: {} });
}

export async function listConstruirPreferences(orgSlug: string, projectSlug: string): Promise<ConstruirPreferenceList> {
  return parseResponse(construirPreferenceListSchema, await request<unknown>(preferencesPath(orgSlug, projectSlug)));
}

export async function deleteConstruirPreference(orgSlug: string, projectSlug: string, preferenceId: string): Promise<void> {
  await request<unknown>(`${preferencesPath(orgSlug, projectSlug)}/${encodeURIComponent(preferenceId)}`, { method: 'DELETE' });
}

/** `turnId` names the turn, so {@link stopConstruirTurn} can stop it. */
async function post(path: string, body: unknown, signal: AbortSignal | undefined, turnId: string | undefined): Promise<Response> {
  const init = await buildFetchInit(path, { method: 'POST', body }, true);
  const headers = { ...(init.headers as Record<string, string>), ...(turnId ? { [CONSTRUIR_TURN_HEADER]: turnId } : {}) };
  const response = await fetch(path, { ...init, headers, signal });
  if (!response.ok) throw await streamRequestError(response);
  return response;
}

function readEvents(response: Response, onEvent: ConstruirEventHandler): Promise<void> {
  return readSseStream(response, (data) => {
    const result = construirEventSchema.safeParse(data);
    if (result.success) onEvent(result.data);
  });
}

export async function sendConstruirMessage(
  orgSlug: string,
  projectSlug: string,
  conversationId: string,
  input: SendConstruirMessageInput,
  onEvent: ConstruirEventHandler,
  signal?: AbortSignal,
  turnId?: string,
): Promise<void> {
  await readEvents(await post(`${conversationPath(orgSlug, projectSlug, conversationId)}/messages`, input, signal, turnId), onEvent);
}

/** `'streamed'` when answering continued the turn; `'accepted'` when the caller has to re-read the
 * conversation to see what changed. */
export async function answerConstruirCard(
  orgSlug: string,
  projectSlug: string,
  conversationId: string,
  answer: ConstruirCardAnswer,
  onEvent: ConstruirEventHandler,
  signal?: AbortSignal,
  turnId?: string,
): Promise<'streamed' | 'accepted'> {
  const response = await post(`${conversationPath(orgSlug, projectSlug, conversationId)}/card`, answer, signal, turnId);
  if (!response.headers.get('content-type')?.startsWith('text/event-stream')) return 'accepted';
  await readEvents(response, onEvent);
  return 'streamed';
}

/** Stops the turn on the server, which a dropped connection does not. Resolves once it is saved; `false` when it
 * was not running. */
export async function stopConstruirTurn(orgSlug: string, projectSlug: string, conversationId: string, turnId: string): Promise<boolean> {
  const body = await request<unknown>(`${conversationPath(orgSlug, projectSlug, conversationId)}/stop`, { method: 'POST', body: { turnId } });
  return parseResponse(stoppedConstruirTurnSchema, body).stopped;
}

export async function undoConstruirEdit(orgSlug: string, projectSlug: string, conversationId: string, editId: string): Promise<ConstruirDocumentEdit> {
  const body = await request<{ edit?: unknown }>(`${conversationPath(orgSlug, projectSlug, conversationId)}/edits/${encodeURIComponent(editId)}/undo`, { method: 'POST' });
  return parseResponse(construirDocumentEditSchema, body.edit);
}

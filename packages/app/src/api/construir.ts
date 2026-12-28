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
  construirRequirementsSchema,
  type ConstruirCardAnswer,
  type ConstruirConversation,
  type ConstruirConversationDetail,
  type ConstruirConversationList,
  type ConstruirDocumentEdit,
  type ConstruirEvent,
  type ConstruirJustificationOptions,
  type ConstruirJustifyInput,
  type ConstruirRequirements,
  type SendConstruirMessageInput,
} from '@prdm/contracts';
import { ApiClientError } from './api-client-error.js';
import { buildFetchInit, request } from './request.js';
import { readSseStream, streamRequestError } from './sse.js';

export type { ConstruirConversation, ConstruirConversationDetail };

export type ConstruirEventHandler = (event: ConstruirEvent) => void;

function base(orgSlug: string, projectSlug: string): string {
  return `/api/app/organizations/${encodeURIComponent(orgSlug)}/projects/${encodeURIComponent(projectSlug)}/construir/conversations`;
}

function conversationPath(orgSlug: string, projectSlug: string, conversationId: string): string {
  return `${base(orgSlug, projectSlug)}/${encodeURIComponent(conversationId)}`;
}

interface Schema<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

function parsed<T>(schema: Schema<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new ApiClientError(200, 'unknown', 'the server answered with an unexpected shape');
  return result.data;
}

export async function listConstruirConversations(orgSlug: string, projectSlug: string): Promise<ConstruirConversationList> {
  return parsed(construirConversationListSchema, await request<unknown>(base(orgSlug, projectSlug)));
}

export async function createConstruirConversation(orgSlug: string, projectSlug: string): Promise<ConstruirConversation> {
  const body = await request<unknown>(base(orgSlug, projectSlug), { method: 'POST', body: {} });
  // The contract fixes the conversation, not the create envelope: accept it bare or wrapped.
  const wrapped = (body as { conversation?: unknown }).conversation;
  return parsed(construirConversationSchema, wrapped ?? body);
}

export async function getConstruirConversation(orgSlug: string, projectSlug: string, conversationId: string): Promise<ConstruirConversationDetail> {
  return parsed(construirConversationDetailSchema, await request<unknown>(conversationPath(orgSlug, projectSlug, conversationId)));
}

export async function getConstruirRequirements(orgSlug: string, projectSlug: string, conversationId: string): Promise<ConstruirRequirements> {
  const body = await request<{ requirements?: unknown }>(`${conversationPath(orgSlug, projectSlug, conversationId)}/requirements`);
  return parsed(construirRequirementsSchema, body.requirements);
}

export async function getConstruirJustification(orgSlug: string, projectSlug: string, conversationId: string): Promise<ConstruirJustificationOptions> {
  return parsed(construirJustificationOptionsSchema, await request<unknown>(`${conversationPath(orgSlug, projectSlug, conversationId)}/justification`));
}

/** What is left to publish is read again by the caller, like after any other change. */
export async function justifyConstruirDocument(orgSlug: string, projectSlug: string, conversationId: string, input: ConstruirJustifyInput): Promise<void> {
  await request<unknown>(`${conversationPath(orgSlug, projectSlug, conversationId)}/justification`, { method: 'POST', body: input });
}

async function post(path: string, body: unknown, signal: AbortSignal | undefined): Promise<Response> {
  const init = await buildFetchInit(path, { method: 'POST', body }, true);
  const response = await fetch(path, { ...init, signal });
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
): Promise<void> {
  await readEvents(await post(`${conversationPath(orgSlug, projectSlug, conversationId)}/messages`, input, signal), onEvent);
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
): Promise<'streamed' | 'accepted'> {
  const response = await post(`${conversationPath(orgSlug, projectSlug, conversationId)}/card`, answer, signal);
  if (!response.headers.get('content-type')?.startsWith('text/event-stream')) return 'accepted';
  await readEvents(response, onEvent);
  return 'streamed';
}

export async function undoConstruirEdit(orgSlug: string, projectSlug: string, conversationId: string, editId: string): Promise<ConstruirDocumentEdit> {
  const body = await request<{ edit?: unknown }>(`${conversationPath(orgSlug, projectSlug, conversationId)}/edits/${encodeURIComponent(editId)}/undo`, { method: 'POST' });
  return parsed(construirDocumentEditSchema, body.edit);
}

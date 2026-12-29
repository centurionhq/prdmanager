/** `.../construir/conversations/:id/attachments` (SDD-155, R18.1) and the preview of a pending import. */
import { z } from 'zod';
import { attachmentTypeSchema, type AnnotationCapture } from '@prdm/contracts';
import { projectApiPath } from './design.js';
import { parseResponse } from './parse-response.js';
import { request } from './request.js';

const attachmentViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: attachmentTypeSchema,
  bytes: z.number(),
  width: z.number().nullable(),
  height: z.number().nullable(),
  createdAt: z.string(),
  path: z.string().nullable(),
  /** Whether the model can be given its text. */
  readable: z.boolean(),
});
export type AttachmentView = z.infer<typeof attachmentViewSchema>;

const conversationPath = (orgSlug: string, projectSlug: string, conversationId: string) => `${projectApiPath(orgSlug, projectSlug)}/construir/conversations/${encodeURIComponent(conversationId)}`;

export async function listAttachments(orgSlug: string, projectSlug: string, conversationId: string): Promise<AttachmentView[]> {
  const body = await request<unknown>(`${conversationPath(orgSlug, projectSlug, conversationId)}/attachments`);
  return parseResponse(z.object({ attachments: z.array(attachmentViewSchema) }), body).attachments;
}

export async function uploadAttachment(orgSlug: string, projectSlug: string, conversationId: string, file: File): Promise<AttachmentView> {
  const form = new FormData();
  form.append('file', file);
  const body = await request<unknown>(`${conversationPath(orgSlug, projectSlug, conversationId)}/attachments`, { method: 'POST', body: form });
  return parseResponse(z.object({ attachment: attachmentViewSchema }), body).attachment;
}

/** The server draws the marked screen and attaches the picture, for people (WO-1074). */
export async function requestAnnotationCapture(orgSlug: string, projectSlug: string, conversationId: string, shot: AnnotationCapture): Promise<void> {
  await request<unknown>(`${conversationPath(orgSlug, projectSlug, conversationId)}/attachments/captures`, { method: 'POST', body: shot });
}

/** The address, on the isolated preview origin, of what the pending import card holds. */
export async function requestImportPreview(orgSlug: string, projectSlug: string, conversationId: string): Promise<{ url: string }> {
  const body = await request<unknown>(`${conversationPath(orgSlug, projectSlug, conversationId)}/import-preview`, { method: 'POST' });
  return parseResponse(z.object({ url: z.string().max(2000) }), body);
}

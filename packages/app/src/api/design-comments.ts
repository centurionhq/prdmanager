/** `.../designs/:id/comments` (SDD-142, WO-960). What a comment says is a person's text: data, shown as such. */
import { z } from 'zod';
import { designCommentSchema, type DesignComment } from '@prdm/contracts';
import { designApiPath } from './design.js';
import { parseResponse } from './parse-response.js';
import { request } from './request.js';

export async function listDesignComments(orgSlug: string, projectSlug: string, designId: string): Promise<DesignComment[]> {
  const body = await request<unknown>(`${designApiPath(orgSlug, projectSlug, designId)}/comments`);
  return parseResponse(z.object({ comments: z.array(designCommentSchema) }), body).comments;
}

export async function resolveDesignComment(orgSlug: string, projectSlug: string, designId: string, commentId: string): Promise<void> {
  await request<unknown>(`${designApiPath(orgSlug, projectSlug, designId)}/comments/${encodeURIComponent(commentId)}`, { method: 'PATCH', body: { status: 'resolved' } });
}

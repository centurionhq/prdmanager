/** `.../designs/:id/revisions` (SDD-141, WO-944). */
import { z } from 'zod';
import { designRevisionSchema, type DesignRevision } from '@prdm/contracts';
import { designApiPath } from './design.js';
import { parseResponse } from './parse-response.js';
import { request } from './request.js';

export async function listDesignRevisions(orgSlug: string, projectSlug: string, designId: string): Promise<DesignRevision[]> {
  const body = await request<unknown>(`${designApiPath(orgSlug, projectSlug, designId)}/revisions`);
  return parseResponse(z.object({ revisions: z.array(designRevisionSchema) }), body).revisions;
}

/** Writes the files of `number` as a new revision. `expectedRevision` refuses it if the design moved on. */
export async function restoreDesignRevision(orgSlug: string, projectSlug: string, designId: string, number: number, expectedRevision: number): Promise<DesignRevision> {
  const body = await request<unknown>(`${designApiPath(orgSlug, projectSlug, designId)}/revisions/${number}/restore`, { method: 'POST', body: { expectedRevision } });
  return parseResponse(z.object({ revision: designRevisionSchema }), body).revision;
}

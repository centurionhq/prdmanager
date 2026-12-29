/** `.../media` (SDD-156): which media features the server offers. */
import { z } from 'zod';
import { projectApiPath } from './design.js';
import { parseResponse } from './parse-response.js';
import { request } from './request.js';

const capabilitiesSchema = z.object({
  capabilities: z.array(z.object({ feature: z.enum(['image', 'voice', 'music', 'video']), available: z.boolean(), reason: z.string() })),
});
export type MediaCapabilityView = z.infer<typeof capabilitiesSchema>['capabilities'][number];

export async function mediaCapabilities(orgSlug: string, projectSlug: string): Promise<readonly MediaCapabilityView[]> {
  return parseResponse(capabilitiesSchema, await request<unknown>(`${projectApiPath(orgSlug, projectSlug)}/media`)).capabilities;
}

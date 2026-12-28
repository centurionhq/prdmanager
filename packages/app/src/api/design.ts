/**
 * `.../designs`, `.../design-jobs` and `.../design-systems` (SDD-141, WO-943). The design, file and job shapes
 * are the contract's; the envelopes, preview, availability, quota, progress and design systems are not in
 * `@prdm/contracts` yet and are fixed here for the server (WO-927..937) to answer.
 */
import { z } from 'zod';
import { designFileSchema, designJobSchema, designPathSchema, designProjectSchema, type DesignProject } from '@prdm/contracts';
import { parseResponse } from './parse-response.js';
import { request } from './request.js';

const count = z.number().int().nonnegative();

export const designJobViewSchema = designJobSchema.extend({
  /** The step being done, when the job reports one. */
  progress: z.object({ step: count, total: z.number().int().positive(), label: z.string().max(200) }).optional(),
});
export type DesignJobView = z.infer<typeof designJobViewSchema>;

const quotaSchema = z.object({ used: count, limit: count });
const designJobsSchema = z.object({
  jobs: z.array(designJobViewSchema),
  availability: z.object({ enabled: z.boolean(), reason: z.string().max(500).nullable() }),
  quota: z.object({ chat: quotaSchema, design: quotaSchema }).nullable(),
});
export type DesignJobs = z.infer<typeof designJobsSchema>;
export type DesignQuota = NonNullable<DesignJobs['quota']>;

const designDetailSchema = z.object({ design: designProjectSchema, files: z.array(designFileSchema) });
export type DesignDetail = z.infer<typeof designDetailSchema>;

const fileContentSchema = z.object({ path: designPathSchema, version: z.number().int().positive(), content: z.string() });
export type DesignFileContent = z.infer<typeof fileContentSchema>;

const previewSchema = z.object({ url: z.string().max(2000) });

const designSystemSchema = z.object({
  id: z.string().min(1).max(100),
  name: z.string().min(1).max(100),
  category: z.string().max(100),
  theme: z.string().max(50),
  /** Painted as they come, so nothing but a plain colour is accepted. */
  swatches: z.array(z.string().regex(/^#[0-9a-fA-F]{6}$/)).max(6),
});
export type DesignSystemSummary = z.infer<typeof designSystemSchema>;
const designSystemsSchema = z.object({ systems: z.array(designSystemSchema), activeId: z.string().nullable() });
export type DesignSystems = z.infer<typeof designSystemsSchema>;

export function projectApiPath(orgSlug: string, projectSlug: string): string {
  return `/api/app/organizations/${encodeURIComponent(orgSlug)}/projects/${encodeURIComponent(projectSlug)}`;
}

export function designApiPath(orgSlug: string, projectSlug: string, designId: string): string {
  return `${projectApiPath(orgSlug, projectSlug)}/designs/${encodeURIComponent(designId)}`;
}

function ofConversation(path: string, conversationId: string): string {
  return `${path}?${new URLSearchParams({ conversationId }).toString()}`;
}

export async function listDesigns(orgSlug: string, projectSlug: string, conversationId: string): Promise<DesignProject[]> {
  const body = await request<unknown>(ofConversation(`${projectApiPath(orgSlug, projectSlug)}/designs`, conversationId));
  return parseResponse(z.object({ designs: z.array(designProjectSchema) }), body).designs;
}

export async function getDesign(orgSlug: string, projectSlug: string, designId: string): Promise<DesignDetail> {
  return parseResponse(designDetailSchema, await request<unknown>(designApiPath(orgSlug, projectSlug, designId)));
}

export async function getDesignFile(orgSlug: string, projectSlug: string, designId: string, path: string): Promise<DesignFileContent> {
  const body = await request<unknown>(`${designApiPath(orgSlug, projectSlug, designId)}/file?${new URLSearchParams({ path }).toString()}`);
  return parseResponse(z.object({ file: fileContentSchema }), body).file;
}

/** A short-lived signed address on the preview origin (ADR-013 D7). Without `revision`, the current one. */
export async function requestDesignPreview(orgSlug: string, projectSlug: string, designId: string, input: { path: string; revision?: number }): Promise<{ url: string }> {
  return parseResponse(previewSchema, await request<unknown>(`${designApiPath(orgSlug, projectSlug, designId)}/preview`, { method: 'POST', body: input }));
}

export async function listDesignJobs(orgSlug: string, projectSlug: string, conversationId: string): Promise<DesignJobs> {
  return parseResponse(designJobsSchema, await request<unknown>(ofConversation(`${projectApiPath(orgSlug, projectSlug)}/design-jobs`, conversationId)));
}

async function actOnJob(orgSlug: string, projectSlug: string, jobId: string, action: 'cancel' | 'retry'): Promise<void> {
  await request<unknown>(`${projectApiPath(orgSlug, projectSlug)}/design-jobs/${encodeURIComponent(jobId)}/${action}`, { method: 'POST' });
}

export function cancelDesignJob(orgSlug: string, projectSlug: string, jobId: string): Promise<void> {
  return actOnJob(orgSlug, projectSlug, jobId, 'cancel');
}

export function retryDesignJob(orgSlug: string, projectSlug: string, jobId: string): Promise<void> {
  return actOnJob(orgSlug, projectSlug, jobId, 'retry');
}

export async function listDesignSystems(orgSlug: string, projectSlug: string): Promise<DesignSystems> {
  return parseResponse(designSystemsSchema, await request<unknown>(`${projectApiPath(orgSlug, projectSlug)}/design-systems`));
}

export async function setActiveDesignSystem(orgSlug: string, projectSlug: string, id: string): Promise<void> {
  await request<unknown>(`${projectApiPath(orgSlug, projectSlug)}/design-systems/active`, { method: 'PUT', body: { id } });
}

/** Back and forth over the revisions (WO-949). `expectedRevision` refuses it (409) if the design moved on. */
export async function stepDesign(orgSlug: string, projectSlug: string, designId: string, direction: 'undo' | 'redo', expectedRevision: number): Promise<{ revision: number }> {
  const body = await request<unknown>(`${designApiPath(orgSlug, projectSlug, designId)}/${direction}`, { method: 'POST', body: { expectedRevision } });
  return parseResponse(z.object({ revision: count }), body);
}

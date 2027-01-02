/**
 * `.../designs` and `.../design-jobs` (SDD-141, WO-943). The design, file and job shapes
 * are the contract's; the envelopes, preview, availability, quota and progress are not in
 * `@prdm/contracts` yet and are fixed here for the server (WO-927..937) to answer.
 */
import { z } from 'zod';
import { DESIGN_PREVIEW_PATHS_MAX, type DeckEditRequest, designFileSchema, designJobSchema, designPathSchema, designPinPreviewSchema,
  designProjectSchema,
  type DesignDocumentLink,
  type DesignPinPreview, type DesignProject } from '@prdm/contracts';
import { parseResponse } from './parse-response.js';
import { request } from './request.js';

const count = z.number().int().nonnegative();

export const designJobViewSchema = designJobSchema.extend({
  /** The step being done, when the job reports one. An older server sends only the step and its label. */
  progress: z
    .object({
      step: count,
      total: z.number().int().positive(),
      label: z.string().max(200),
      phase: z.enum(['planning', 'screen', 'checking', 'critique', 'change']).optional(),
      screen: z.number().int().positive().optional(),
      screens: z.number().int().positive().optional(),
      file: z.string().max(200).optional(),
      /** A cut answer is being retried. */
      cut: z.boolean().optional(),
    })
    .optional(),
  /** Tokens spent by the job over what it may spend. */
  usage: z.object({ used: count, budget: count }).optional(),
  /** The screens the job left written. */
  saved: z.array(z.string().max(200)).max(200).optional(),
  /** Of a cancelled job: what became of what it wrote. */
  written: z.enum(['none', 'undecided', 'kept', 'discarded', 'keep_only']).optional(),
  /** Of a finished job: what is left to look at in what it delivered. */
  notes: z.array(z.string().max(50)).max(10).optional(),
  /** The design had no revision before this job. */
  designIsNew: z.boolean().optional(),
});
export type DesignJobView = z.infer<typeof designJobViewSchema>;

const quotaSchema = z.object({ used: count, limit: count });
const designJobsSchema = z.object({
  jobs: z.array(designJobViewSchema),
  availability: z.object({ enabled: z.boolean(), reason: z.string().max(500).nullable() }),
  quota: z.object({ chat: quotaSchema, design: quotaSchema }).nullable(),
  /** How many more design jobs fit in the queue, and how many screens today's quota allows. Absent from an older server. */
  room: z.object({ queue: count, screens: count }).optional(),
});
export type DesignJobs = z.infer<typeof designJobsSchema>;
export type DesignQuota = NonNullable<DesignJobs['quota']>;
export type DesignRoom = NonNullable<DesignJobs['room']>;

const designDetailSchema = z.object({ design: designProjectSchema, files: z.array(designFileSchema) });
export type DesignDetail = z.infer<typeof designDetailSchema>;

const fileContentSchema = z.object({ path: designPathSchema, version: z.number().int().positive(), content: z.string() });
export type DesignFileContent = z.infer<typeof fileContentSchema>;

const previewSchema = z.object({ url: z.string().max(2000) });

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

/** The designs that illustrate a document, whichever conversation made them (WO-1227). */
export async function listDocumentDesigns(orgSlug: string, projectSlug: string, docId: string): Promise<DesignProject[]> {
  const body = await request<unknown>(`${projectApiPath(orgSlug, projectSlug)}/designs?${new URLSearchParams({ docId }).toString()}`);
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
export async function requestDesignPreview(orgSlug: string, projectSlug: string, designId: string, input: { path: string; revision?: number; approved?: true }): Promise<{ url: string }> {
  return parseResponse(previewSchema, await request<unknown>(`${designApiPath(orgSlug, projectSlug, designId)}/preview`, { method: 'POST', body: input }));
}

const previewsSchema = z.object({ urls: z.array(z.object({ path: z.string().max(200), url: z.string().max(2000) })).max(DESIGN_PREVIEW_PATHS_MAX) });

/** The addresses of several screens of one revision, in one request (WO-1127). */
export async function requestDesignPreviews(orgSlug: string, projectSlug: string, designId: string, input: { paths: readonly string[]; revision?: number; approved?: true }): Promise<{ path: string; url: string }[]> {
  return parseResponse(previewsSchema, await request<unknown>(`${designApiPath(orgSlug, projectSlug, designId)}/preview`, { method: 'POST', body: input })).urls;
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

/** Keeps or discards what a cancelled job wrote; 409 once the design moved on and it cannot be discarded. */
export async function settleDesignJob(orgSlug: string, projectSlug: string, jobId: string, action: 'keep' | 'discard'): Promise<void> {
  await request<unknown>(`${projectApiPath(orgSlug, projectSlug)}/design-jobs/${encodeURIComponent(jobId)}/written`, { method: 'POST', body: { action } });
}

/** Back and forth over the revisions (WO-949). `expectedRevision` refuses it (409) if the design moved on. */
/** Moves, duplicates or deletes one slide of a deck (SDD-154 F5-22). */
export async function editSlides(orgSlug: string, projectSlug: string, designId: string, edit: DeckEditRequest): Promise<{ revision: number; slide: { id: string; number: number; title: string } }> {
  const body = await request<unknown>(`${designApiPath(orgSlug, projectSlug, designId)}/slides`, { method: 'POST', body: edit });
  return parseResponse(z.object({ revision: count, slide: z.object({ id: z.string(), number: count, title: z.string() }) }), body);
}

export async function stepDesign(orgSlug: string, projectSlug: string, designId: string, direction: 'undo' | 'redo', expectedRevision: number): Promise<{ revision: number }> {
  const body = await request<unknown>(`${designApiPath(orgSlug, projectSlug, designId)}/${direction}`, { method: 'POST', body: { expectedRevision } });
  return parseResponse(z.object({ revision: count }), body);
}

/** Associates a design with a document, or with none (SDD-168 D7). */
export async function linkDesignDocument(orgSlug: string, projectSlug: string, designId: string, input: DesignDocumentLink): Promise<void> {
  await request<unknown>(`${designApiPath(orgSlug, projectSlug, designId)}/document`, { method: 'PUT', body: input });
}

/** What publishing that document now would pin (WO-1211). */
export async function getDesignPins(orgSlug: string, projectSlug: string, docId: string): Promise<DesignPinPreview> {
  return parseResponse(designPinPreviewSchema, await request<unknown>(`${projectApiPath(orgSlug, projectSlug)}/documents/${encodeURIComponent(docId)}/design-pins`));
}

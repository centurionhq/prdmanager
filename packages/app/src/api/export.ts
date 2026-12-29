/** `.../designs/:designId/exports` (SDD-155): what a design can be exported to, its jobs and their files. */
import { z } from 'zod';
import { exportCapabilitySchema, exportJobSchema, type ExportCapability, type ExportJob, type ExportRequest } from '@prdm/contracts';
import { designApiPath } from './design.js';
import { parseResponse } from './parse-response.js';
import { request } from './request.js';

export interface DesignExports {
  readonly capabilities: readonly ExportCapability[];
  readonly exports: readonly ExportJob[];
}

const listSchema = z.object({ capabilities: z.array(exportCapabilitySchema), exports: z.array(exportJobSchema) });
const oneSchema = z.object({ export: exportJobSchema });

const base = (orgSlug: string, projectSlug: string, designId: string) => `${designApiPath(orgSlug, projectSlug, designId)}/exports`;

export async function listExports(orgSlug: string, projectSlug: string, designId: string): Promise<DesignExports> {
  return parseResponse(listSchema, await request<unknown>(base(orgSlug, projectSlug, designId)));
}

export async function requestExport(orgSlug: string, projectSlug: string, designId: string, input: ExportRequest): Promise<ExportJob> {
  return parseResponse(oneSchema, await request<unknown>(base(orgSlug, projectSlug, designId), { method: 'POST', body: input })).export;
}

export async function actOnExport(orgSlug: string, projectSlug: string, job: ExportJob, action: 'cancel' | 'retry'): Promise<void> {
  await request<unknown>(`${base(orgSlug, projectSlug, job.designId)}/${encodeURIComponent(job.id)}/${action}`, { method: 'POST' });
}

/** A plain link: the session goes with it, and the server only ever hands it back as a download. */
export const exportDownloadUrl = (orgSlug: string, projectSlug: string, job: ExportJob): string =>
  `${base(orgSlug, projectSlug, job.designId)}/${encodeURIComponent(job.id)}/download`;

/** The link a person adds to the PRD (WO-1071): the package of the design as it is when followed. */
export const handoffUrl = (orgSlug: string, projectSlug: string, designId: string): string =>
  `${window.location.origin}${designApiPath(orgSlug, projectSlug, designId)}/handoff`;

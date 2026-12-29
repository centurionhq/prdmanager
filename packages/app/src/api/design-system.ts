/**
 * `.../design-systems` (SDD-153, WO-1015): the catalog, a system and its versions, its approval, and taking
 * one out or bringing one in. Every document is checked against the contract before the screen reads it.
 */
import { z } from 'zod';
import { designSystemDocumentSchema, designSystemStatusSchema, type DesignSystemDocument } from '@prdm/contracts';
import { ApiClientError } from './api-client-error.js';
import { projectApiPath } from './design.js';
import { parseResponse } from './parse-response.js';
import { request } from './request.js';

const version = z.number().int().positive();

const summarySchema = z.object({
  id: z.string().min(1).max(100),
  name: z.string().max(100),
  category: z.string().max(100),
  theme: z.string().max(50),
  /** Painted as they come, so nothing but a plain colour is accepted. */
  swatches: z.array(z.string().regex(/^#[0-9a-fA-F]{6}$/)).max(6),
  source: z.enum(['shipped', 'project']),
  status: designSystemStatusSchema,
  version,
});
export type SystemSummary = z.infer<typeof summarySchema>;

const listSchema = z.object({ systems: z.array(summarySchema), categories: z.array(z.string().max(100)), activeId: z.string().nullable() });
export type SystemList = z.infer<typeof listSchema>;

const systemSchema = z.object({
  id: z.string().min(1).max(100),
  name: z.string().max(100),
  source: z.enum(['shipped', 'project']).default('project'),
  status: designSystemStatusSchema,
  version,
  approvedVersion: version.nullable(),
  document: designSystemDocumentSchema.nullable(),
});
export type SystemDetail = z.infer<typeof systemSchema>;

const versionSchema = z.object({ version, createdBy: z.string(), createdAt: z.string(), approvedBy: z.string().nullable(), approvedAt: z.string().nullable() });
export type SystemVersion = z.infer<typeof versionSchema>;

export type ExportFormat = 'json' | 'css' | 'tailwind' | 'zip';

export interface ExportedFile {
  readonly filename: string;
  readonly blob: Blob;
}

const base = (orgSlug: string, projectSlug: string): string => `${projectApiPath(orgSlug, projectSlug)}/design-systems`;
const one = (orgSlug: string, projectSlug: string, id: string): string => `${base(orgSlug, projectSlug)}/${encodeURIComponent(id)}`;

const system = (body: unknown): SystemDetail => parseResponse(systemSchema, body);

export async function listSystems(orgSlug: string, projectSlug: string): Promise<SystemList> {
  return parseResponse(listSchema, await request<unknown>(base(orgSlug, projectSlug)));
}

export async function getSystem(orgSlug: string, projectSlug: string, id: string): Promise<SystemDetail> {
  return system(await request<unknown>(one(orgSlug, projectSlug, id)));
}

/** A short-lived signed address of the system's sample on the preview origin (ADR-013 D7). */
export async function previewSystem(orgSlug: string, projectSlug: string, id: string): Promise<{ url: string }> {
  return parseResponse(z.object({ url: z.string().max(2000).regex(/^https?:\/\//) }), await request<unknown>(`${one(orgSlug, projectSlug, id)}/preview`, { method: 'POST', body: {} }));
}

export async function activateSystem(orgSlug: string, projectSlug: string, id: string): Promise<void> {
  await request<unknown>(`${base(orgSlug, projectSlug)}/active`, { method: 'PUT', body: { id } });
}

export async function createSystem(orgSlug: string, projectSlug: string, input: { name: string; from?: string }): Promise<SystemDetail> {
  return system(await request<unknown>(base(orgSlug, projectSlug), { method: 'POST', body: input }));
}

export async function changeSystem(orgSlug: string, projectSlug: string, id: string, expectedVersion: number, changes: Partial<DesignSystemDocument>): Promise<SystemDetail> {
  return system(await request<unknown>(one(orgSlug, projectSlug, id), { method: 'PATCH', body: { expectedVersion, ...changes } }));
}

export async function listSystemVersions(orgSlug: string, projectSlug: string, id: string): Promise<SystemVersion[]> {
  return parseResponse(z.object({ versions: z.array(versionSchema) }), await request<unknown>(`${one(orgSlug, projectSlug, id)}/versions`)).versions;
}

/** Writes an earlier version again as a new one; without `to`, the one before. */
export async function undoSystem(orgSlug: string, projectSlug: string, id: string, expectedVersion: number, to?: number): Promise<SystemDetail> {
  return system(await request<unknown>(`${one(orgSlug, projectSlug, id)}/undo`, { method: 'POST', body: { expectedVersion, ...(to !== undefined && { version: to }) } }));
}

export async function approveSystem(orgSlug: string, projectSlug: string, id: string, approved: number): Promise<SystemDetail> {
  return system(await request<unknown>(`${one(orgSlug, projectSlug, id)}/approve`, { method: 'POST', body: { version: approved } }));
}

/** Not JSON: the server answers with the file itself. */
export async function exportSystem(orgSlug: string, projectSlug: string, id: string, format: ExportFormat): Promise<ExportedFile> {
  const response = await fetch(`${one(orgSlug, projectSlug, id)}/export?format=${format}`, { credentials: 'include' });
  if (!response.ok) throw new ApiClientError(response.status, 'unknown', 'the export failed');
  const filename = /filename="([\w.-]{1,120})"/.exec(response.headers.get('content-disposition') ?? '')?.[1];
  return { filename: filename ?? `design-system.${format}`, blob: await response.blob() };
}

export async function importSystem(orgSlug: string, projectSlug: string, archive: string): Promise<SystemDetail> {
  return system(await request<unknown>(`${base(orgSlug, projectSlug)}/import`, { method: 'POST', body: { archive } }));
}

export async function createSystemFromFiles(orgSlug: string, projectSlug: string, input: { name: string; files: { name: string; content: string }[] }): Promise<{ system: SystemDetail; unrecognized: string[] }> {
  const body = await request<unknown>(`${base(orgSlug, projectSlug)}/from-files`, { method: 'POST', body: input });
  return parseResponse(z.object({ system: systemSchema, unrecognized: z.array(z.string().max(500)) }), body);
}

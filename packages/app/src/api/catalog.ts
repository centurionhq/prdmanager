/** `.../catalog` (SDD-154, WO-1032). Every answer is checked against the contract before a screen reads it. */
import {
  catalogDetailSchema,
  catalogListSchema,
  templatePreviewSchema,
  userContentDetailSchema,
  userContentListSchema,
  useTemplateResponseSchema,
  type CatalogDetail,
  type CatalogList,
  type CatalogType,
  type UserContentDetail,
  type UserContentList,
  type UseTemplateResponse,
} from '@prdm/contracts';
import { projectApiPath } from './design.js';
import { parseResponse } from './parse-response.js';
import { request } from './request.js';

const base = (orgSlug: string, projectSlug: string) => `${projectApiPath(orgSlug, projectSlug)}/catalog`;

export async function getCatalog(orgSlug: string, projectSlug: string): Promise<CatalogList> {
  return parseResponse(catalogListSchema, await request<unknown>(base(orgSlug, projectSlug)));
}

export async function getCatalogDetail(orgSlug: string, projectSlug: string, type: CatalogType, id: string): Promise<CatalogDetail> {
  return parseResponse(catalogDetailSchema, await request<unknown>(`${base(orgSlug, projectSlug)}/${type}/${encodeURIComponent(id)}`));
}

/** A short-lived signed address of a template's example on the preview origin. */
export async function previewTemplate(orgSlug: string, projectSlug: string, id: string): Promise<{ url: string }> {
  return parseResponse(templatePreviewSchema, await request<unknown>(`${base(orgSlug, projectSlug)}/template/${encodeURIComponent(id)}/preview`, { method: 'POST', body: {} }));
}

export async function createFromTemplate(orgSlug: string, projectSlug: string, id: string, conversationId: string | null): Promise<UseTemplateResponse> {
  const body = conversationId ? { conversationId } : {};
  return parseResponse(useTemplateResponseSchema, await request<unknown>(`${base(orgSlug, projectSlug)}/template/${encodeURIComponent(id)}/designs`, { method: 'POST', body }));
}

/** The project's own skills and templates, and whether this person approves them. */
export async function getOwnContent(orgSlug: string, projectSlug: string): Promise<UserContentList> {
  return parseResponse(userContentListSchema, await request<unknown>(`${base(orgSlug, projectSlug)}/own`));
}

export async function getOwnContentDetail(orgSlug: string, projectSlug: string, id: string): Promise<UserContentDetail> {
  return parseResponse(userContentDetailSchema, await request<unknown>(`${base(orgSlug, projectSlug)}/own/${encodeURIComponent(id)}`));
}

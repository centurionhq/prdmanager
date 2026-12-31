/**
 * `GET /api/app/organizations/:orgSlug/projects/:projectSlug/code-refs` (SDD-012 "Centurion Factory
 * conectado al backend SaaS", WO-341): every governed code reference persisted from the project's last
 * baseline ingestion, read-only, each with its sync verdict. With `blueprintIds`, only theirs (WO-1247).
 */
import type { CodeRefDto, CodeRefSyncVerdictDto } from '@prdm/contracts';
import { buildQuery } from './build-query.js';
import { request } from './request.js';

/** A ref as the server lists it; `verdict` is `null` when there is nothing to compare it with. */
export type ListedCodeRef = CodeRefDto & { readonly verdict?: CodeRefSyncVerdictDto | null };

export function listCodeRefs(orgSlug: string, projectSlug: string, blueprintIds?: readonly string[]): Promise<ListedCodeRef[]> {
  if (blueprintIds?.length === 0) return Promise.resolve([]);
  const query = buildQuery({ blueprints: blueprintIds?.join() });
  return request<{ refs: ListedCodeRef[] }>(
    `/api/app/organizations/${encodeURIComponent(orgSlug)}/projects/${encodeURIComponent(projectSlug)}/code-refs${query}`,
  ).then((r) => r.refs);
}

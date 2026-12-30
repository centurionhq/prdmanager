/**
 * `GET /api/app/organizations/:orgSlug/projects/:projectSlug/code-refs` (SDD-012 "Centurion Factory
 * conectado al backend SaaS", WO-341): every governed code reference persisted from the project's last
 * baseline ingestion, read-only. With `blueprintIds`, only theirs (WO-1247).
 */
import type { CodeRefDto } from '@prdm/contracts';
import { buildQuery } from './build-query.js';
import { request } from './request.js';

export function listCodeRefs(orgSlug: string, projectSlug: string, blueprintIds?: readonly string[]): Promise<CodeRefDto[]> {
  if (blueprintIds?.length === 0) return Promise.resolve([]);
  const query = buildQuery({ blueprints: blueprintIds?.join() });
  return request<{ refs: CodeRefDto[] }>(
    `/api/app/organizations/${encodeURIComponent(orgSlug)}/projects/${encodeURIComponent(projectSlug)}/code-refs${query}`,
  ).then((r) => r.refs);
}

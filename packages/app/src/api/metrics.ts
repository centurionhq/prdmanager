/**
 * `GET /api/app/organizations/:orgSlug/projects/:projectSlug/metrics` (SDD-012 "Centurion Factory
 * conectado al backend SaaS", WO-337): agent/human efficiency, system integrity and traceability, for
 * the Métricas screen.
 */
import type { SuccessMetricsDto } from '@prdm/contracts';
import { request } from './request.js';

/** Por encima del límite de la consulta en el servidor, para que su error llegue antes que este. */
export const METRICS_REQUEST_TIMEOUT_MS = 30_000;

export function getMetrics(orgSlug: string, projectSlug: string): Promise<SuccessMetricsDto> {
  return request<SuccessMetricsDto>(
    `/api/app/organizations/${encodeURIComponent(orgSlug)}/projects/${encodeURIComponent(projectSlug)}/metrics`,
    { timeoutMs: METRICS_REQUEST_TIMEOUT_MS },
  );
}

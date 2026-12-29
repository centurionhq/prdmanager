/**
 * `GET .../projects/:project/construir/metrics` (SDD-140, WO-916): Construir's baseline numbers for one
 * project. Same permissions as the rest of Construir; it aggregates every owner's conversations, so it
 * answers with counts only.
 */
import type { ConstruirMetrics } from '@prdm/contracts';
import type { FastifyInstance } from 'fastify';
import { CONSTRUIR_METRICS_ROUTE, requireConstruirAccess, type ConstruirRouteParams } from './construir-access.js';
import type { RegisterConstruirConversationRoutesOptions } from './construir-conversations.js';

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : Math.round((sorted[middle - 1]! + sorted[middle]!) / 2);
}

export function registerConstruirMetricsRoutes(app: FastifyInstance, opts: RegisterConstruirConversationRoutesOptions): void {
  app.get<{ Params: ConstruirRouteParams }>(CONSTRUIR_METRICS_ROUTE, { config: { access: { kind: 'session' } } }, async (req): Promise<ConstruirMetrics> => {
    const access = await requireConstruirAccess(opts, req, req.params);
    const { conversations, totalTokens, documents } = await access.tenantDb.agent.construirMetrics(access.project.id);
    const published = documents.flatMap((document) => (document.secondsToPublish === null ? [] : [document.secondsToPublish]));
    return {
      conversations,
      draftsCreated: documents.length,
      draftsPublished: published.length,
      changes: documents.reduce((sum, document) => sum + document.changes, 0),
      changesUndone: documents.reduce((sum, document) => sum + document.changesUndone, 0),
      totalTokens,
      medianSecondsToPublish: median(published),
      documents,
    };
  });
}

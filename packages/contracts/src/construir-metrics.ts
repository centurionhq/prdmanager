/**
 * `GET .../projects/:project/construir/metrics` (SDD-140, PRD-046 "Métrica de éxito"): the baseline of
 * Construir, derived from the tables. Counts only, never content.
 */
import { z } from 'zod';

const countSchema = z.number().int().nonnegative();

export const construirDocumentMetricsSchema = z.object({
  docId: z.string(),
  kind: z.string(),
  totalTokens: countSchema,
  changes: countSchema,
  changesUndone: countSchema,
  /** From the start of its conversation to its first publication; `null` while never published. */
  secondsToPublish: countSchema.nullable(),
});
export type ConstruirDocumentMetrics = z.infer<typeof construirDocumentMetricsSchema>;

export const construirMetricsSchema = z.object({
  conversations: countSchema,
  draftsCreated: countSchema,
  draftsPublished: countSchema,
  changes: countSchema,
  changesUndone: countSchema,
  /** Every token of every conversation, with or without a document. */
  totalTokens: countSchema,
  medianSecondsToPublish: countSchema.nullable(),
  documents: z.array(construirDocumentMetricsSchema),
});
export type ConstruirMetrics = z.infer<typeof construirMetricsSchema>;

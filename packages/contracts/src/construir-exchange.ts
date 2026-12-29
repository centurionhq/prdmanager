/**
 * Exporting and importing a design from the conversation (SDD-155; PRD-046 phase 6, canvas
 * `Construir-Exportar*.dc.html` and `-Importar*.dc.html`): the cards that ask the person before anything is
 * queued, fetched or created.
 */
import { z } from 'zod';
import { designImportRequestSchema, designImportSourceSchema } from './attachment.js';
import { DESIGN_LIMITS, designPathSchema } from './design.js';
import { exportFormatSchema, exportViewportSchema } from './export.js';

const id = z.string().min(1).max(100);
/** The same rule as `construirTitleSchema`, which cannot be imported from here without a cycle. */
const title = z.string().min(1).max(200).regex(/^[^\x00-\x1f\x7f]+$/);
const confirm = { id, kind: z.literal('confirm'), title };

export const exportCardSchema = z.object({ ...confirm, action: z.literal('export_design'), designId: z.uuid(), format: exportFormatSchema, viewport: exportViewportSchema.optional() });
export type ExportCard = z.infer<typeof exportCardSchema>;

/** Asks before anything is read from outside. */
export const importCardSchema = z.object({
  ...confirm,
  action: z.literal('import_design'),
  request: designImportRequestSchema,
  /** Why the last try brought nothing: the card is offered again. */
  failure: z.string().max(500).optional(),
});
export type ImportCard = z.infer<typeof importCardSchema>;

/** What was fetched and cleaned, held by the server until the person says to make a design of it. */
export const importedCardSchema = z.object({
  ...confirm,
  action: z.literal('create_imported_design'),
  source: designImportSourceSchema,
  notes: z.array(z.string().max(500)).max(20),
  files: z.array(z.object({ path: designPathSchema, content: z.string().max(DESIGN_LIMITS.maxFileBytes) })).min(1).max(DESIGN_LIMITS.maxFiles),
});
export type ImportedCard = z.infer<typeof importedCardSchema>;

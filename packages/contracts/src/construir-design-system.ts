/**
 * Design systems in the conversation (SDD-153, WO-1012 and WO-1014, canvas `Construir-Sistema*.dc.html`):
 * what the agent may propose, the card that proposes it and what it can put on the canvas. Nothing here is
 * written until the person confirms the card.
 */
import { z } from 'zod';
import { designImportRequestSchema } from './attachment.js';
import { DESIGN_SYSTEM_LIMITS, designSystemDocumentSchema, designTokensSchema } from './design-system.js';

const id = z.string().min(1).max(100);
const version = z.number().int().positive();
const name = designSystemDocumentSchema.shape.name;

/** The parts of a system to set. A token not named stays as it was; components are not written from a chat. */
export const designSystemChangesSchema = z.strictObject({
  name: name.optional(),
  category: designSystemDocumentSchema.shape.category.optional(),
  rules: designSystemDocumentSchema.shape.rules.optional(),
  voice: designSystemDocumentSchema.shape.voice.optional(),
  imageRules: designSystemDocumentSchema.shape.imageRules.optional(),
  color: z.strictObject({ light: designTokensSchema.shape.color.shape.light.optional(), dark: designTokensSchema.shape.color.shape.dark.optional() }).optional(),
  typography: designTokensSchema.shape.typography.optional(),
  spacing: designTokensSchema.shape.spacing.optional(),
  radius: designTokensSchema.shape.radius.optional(),
  shadow: designTokensSchema.shape.shadow.optional(),
});
export type DesignSystemChanges = z.infer<typeof designSystemChangesSchema>;

/** Where a system can be read from outside (R10.5): the same requests as an import, and only these two. */
const sourceRequest = z.discriminatedUnion('source', [designImportRequestSchema.options[0], designImportRequestSchema.options[1]]);

export const designSystemOperationSchema = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('create'), from: z.object({ id, name: z.string().max(100) }).optional(), changes: designSystemChangesSchema.optional() }),
  /** An approved system is not written in place: a draft copy of it takes the changes. */
  z.object({ operation: z.literal('duplicate'), systemId: id, changes: designSystemChangesSchema.optional() }),
  z.object({ operation: z.literal('edit'), systemId: id, version, changes: designSystemChangesSchema }),
  z.object({ operation: z.literal('approve'), systemId: id, version }),
  /** `adminOnly`: the change moves the project to or from a system of its own. */
  z.object({ operation: z.literal('activate'), systemId: id, adminOnly: z.boolean() }),
  z.object({ operation: z.literal('from_files') }),
  z.object({ operation: z.literal('from_source'), request: sourceRequest }),
  z.object({ operation: z.literal('import') }),
]);
export type DesignSystemOperation = z.infer<typeof designSystemOperationSchema>;

export const designSystemCardSchema = z.object({
  id,
  kind: z.literal('confirm'),
  action: z.literal('design_system'),
  /** The name of the system the card is about. */
  title: z.string().min(1).max(200),
  change: designSystemOperationSchema,
});
export type DesignSystemCard = z.infer<typeof designSystemCardSchema>;

export const DESIGN_SYSTEM_UPLOAD = { maxFiles: 5, maxChars: 100_000, maxArchiveBytes: 1024 * 1024 } as const;

/** A file name as the server takes it: no path, nothing that could start a line of a prompt. */
export const designSystemFileNameSchema = z.string().regex(/^[\w. -]{1,100}$/);

export const designSystemFileSchema = z.strictObject({ name: designSystemFileNameSchema, content: z.string().max(DESIGN_SYSTEM_UPLOAD.maxChars) });
export type DesignSystemFile = z.infer<typeof designSystemFileSchema>;

export const designSystemArchiveSchema = z
  .string()
  .min(1)
  .max(Math.ceil(DESIGN_SYSTEM_UPLOAD.maxArchiveBytes / 3) * 4)
  .regex(/^[A-Za-z0-9+/]*={0,2}$/);

/** What the person adds when confirming: the name they wrote and the files they attached. */
export const designSystemAnswerShape = {
  name: name.max(DESIGN_SYSTEM_LIMITS.valueChars).optional(),
  files: z.array(designSystemFileSchema).min(1).max(DESIGN_SYSTEM_UPLOAD.maxFiles).optional(),
  archive: designSystemArchiveSchema.optional(),
};

export const designSystemExportFormatSchema = z.enum(['zip', 'json', 'css', 'tailwind']);

/** What the conversation puts on the «Design system» tab. */
export const designSystemViewSchema = z.discriminatedUnion('view', [
  z.object({ view: z.literal('catalog'), query: z.string().max(100).optional() }),
  z.object({ view: z.literal('system'), id, name: z.string().max(100) }),
  /** `newer`: the version someone else saved while the person was looking. `approved`: it was just approved. */
  z.object({ view: z.literal('history'), id, name: z.string().max(100), newer: version.optional(), approved: z.boolean().optional() }),
  z.object({ view: z.literal('export'), id, name: z.string().max(100), version, format: designSystemExportFormatSchema }),
]);
export type DesignSystemView = z.infer<typeof designSystemViewSchema>;

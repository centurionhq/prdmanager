/**
 * Exporting a design (SDD-155; PRD-046 phase 6): formats, job states and why a format can be disabled.
 */
import { z } from 'zod';
import { designPathSchema } from './design.js';

export const exportFormatSchema = z.enum(['html', 'zip', 'markdown', 'png', 'pdf', 'pptx', 'react', 'handoff', 'webm']);
export type ExportFormat = z.infer<typeof exportFormatSchema>;

/** Drawn by the isolated renderer (R6.11): without isolation they are disabled, never drawn outside it. */
export function exportNeedsRenderer(format: ExportFormat): boolean {
  return format === 'png' || format === 'pdf' || format === 'pptx' || format === 'webm';
}

/** A recording holds a browser for minutes, so only who may edit asks for one. */
export function exportNeedsEdit(format: ExportFormat): boolean {
  return format === 'webm';
}

export const exportStatusSchema = z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled', 'expired']);
export type ExportStatus = z.infer<typeof exportStatusSchema>;

export function isExportFinished(status: ExportStatus): boolean {
  return status !== 'queued' && status !== 'running';
}

export const exportViewportSchema = z.enum(['desktop', 'tablet', 'mobile']);
export type ExportViewport = z.infer<typeof exportViewportSchema>;

export const exportDisabledReasonSchema = z.enum(['isolation_unavailable', 'not_a_deck', 'no_document', 'needs_edit']);
export type ExportDisabledReason = z.infer<typeof exportDisabledReasonSchema>;

export const exportCapabilitySchema = z.discriminatedUnion('available', [
  z.strictObject({ format: exportFormatSchema, available: z.literal(true) }),
  z.strictObject({ format: exportFormatSchema, available: z.literal(false), reason: exportDisabledReasonSchema, message: z.string().min(1).max(500) }),
]);
export type ExportCapability = z.infer<typeof exportCapabilitySchema>;

export const exportRequestSchema = z
  .strictObject({ format: exportFormatSchema, viewport: exportViewportSchema.optional(), screen: designPathSchema.optional() })
  .refine((request) => request.viewport === undefined || request.format === 'png', { path: ['viewport'], message: 'only an image has a screen size' })
  .refine((request) => request.screen === undefined || ['html', 'png', 'react', 'webm'].includes(request.format), { path: ['screen'], message: 'this format is of the whole design' });
export type ExportRequest = z.infer<typeof exportRequestSchema>;

const idSchema = z.string().min(1).max(100);

export const exportJobSchema = z.object({
  id: idSchema,
  designId: idSchema,
  format: exportFormatSchema,
  status: exportStatusSchema,
  errorCode: z.string().max(100).nullable(),
  /** `null` until there is a file. */
  fileName: z
    .string()
    .max(200)
    .regex(/^[A-Za-z0-9_][A-Za-z0-9._-]*$/)
    .nullable(),
  bytes: z.number().int().nonnegative().nullable(),
  /** What could not be converted, told to the person. */
  notes: z.array(z.string().max(500)).max(100),
  createdAt: z.string(),
  finishedAt: z.string().nullable(),
  expiresAt: z.string().nullable(),
});
export type ExportJob = z.infer<typeof exportJobSchema>;

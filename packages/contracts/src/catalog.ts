/**
 * The catalog of skills, templates and prompts (SDD-154, PRD-046 R15): what each card says. Only a `ready`
 * one reaches the agent; the others are listed with why they are not offered.
 */
import { z } from 'zod';
import { designKindSchema } from './design.js';

export const catalogTypeSchema = z.enum(['skill', 'template', 'prompt']);
export type CatalogType = z.infer<typeof catalogTypeSchema>;

export const catalogStatusSchema = z.enum(['ready', 'needs_provider', 'needs_code', 'no_content']);
export type CatalogStatus = z.infer<typeof catalogStatusSchema>;

/** Written here, adapted from the pinned upstream (ADR-014), or added by someone of the organization. */
export const catalogOriginSchema = z.enum(['own', 'adapted', 'user']);
export type CatalogOrigin = z.infer<typeof catalogOriginSchema>;

export const catalogEntrySchema = z
  .strictObject({
    id: z.string().min(1).max(100),
    type: catalogTypeSchema,
    name: z.string().min(1).max(200),
    /** When to use it: one line. */
    when: z.string().max(500),
    kinds: z.array(designKindSchema),
    /** What it needs to do its work. Informative: it grants nothing. */
    tools: z.array(z.string().min(1).max(100)).max(20),
    status: catalogStatusSchema,
    /** Why it is not offered; `null` exactly when it is ready. */
    reason: z.string().trim().min(1).max(500).nullable(),
    origin: catalogOriginSchema,
  })
  .refine((entry) => (entry.status === 'ready') === (entry.reason === null), { path: ['reason'], message: 'a reason when it is not ready, and only then' });
export type CatalogEntry = z.infer<typeof catalogEntrySchema>;

export const catalogListSchema = z.object({ entries: z.array(catalogEntrySchema) });
export type CatalogList = z.infer<typeof catalogListSchema>;

export const catalogDetailSchema = z.object({
  entry: catalogEntrySchema,
  /** A line on where it comes from. */
  note: z.string(),
  attribution: z.object({ author: z.string(), license: z.string(), source: z.string() }).nullable(),
});
export type CatalogDetail = z.infer<typeof catalogDetailSchema>;

export const useTemplateRequestSchema = z.strictObject({ conversationId: z.uuid().optional() });
export const useTemplateResponseSchema = z.object({ designId: z.string(), title: z.string() });
export type UseTemplateResponse = z.infer<typeof useTemplateResponseSchema>;
export const templatePreviewSchema = z.object({ url: z.string() });

/** Skills and templates of the organization's own people (PRD-046 R15.5): untrusted text until an admin approves it. */
export const userContentTypeSchema = z.enum(['skill', 'template']);
export type UserContentType = z.infer<typeof userContentTypeSchema>;

export const userContentStatusSchema = z.enum(['pending', 'approved', 'rejected']);
export type UserContentStatus = z.infer<typeof userContentStatusSchema>;

export const USER_CONTENT_LIMITS = {
  maxFiles: 10,
  maxFileBytes: 64 * 1024,
  maxTotalBytes: 256 * 1024,
  maxName: 100,
  maxWhen: 300,
  maxReason: 500,
  maxPerProject: 100,
} as const;

const userContentNameSchema = z.string().trim().min(1).max(USER_CONTENT_LIMITS.maxName).regex(/^[^\p{Cc}]+$/u, 'one line');
const userContentWhenSchema = z.string().trim().min(1).max(USER_CONTENT_LIMITS.maxWhen).regex(/^[^\p{Cc}]+$/u, 'one line');

/** What is uploaded: the server checks every path and file and takes all of them or none. */
export const userContentUploadSchema = z.strictObject({
  type: userContentTypeSchema,
  name: userContentNameSchema,
  when: userContentWhenSchema,
  kinds: z.array(designKindSchema).max(9).default([]),
  files: z.array(z.strictObject({ path: z.string().max(300), content: z.string() })).min(1).max(100),
});
export type UserContentUpload = z.input<typeof userContentUploadSchema>;

export const userContentSummarySchema = z.object({
  id: z.uuid(),
  type: userContentTypeSchema,
  name: z.string(),
  when: z.string(),
  status: userContentStatusSchema,
  version: z.number().int().positive(),
  createdByName: z.string(),
  reason: z.string().nullable(),
});
export type UserContentSummary = z.infer<typeof userContentSummarySchema>;

export const userContentListSchema = z.object({ items: z.array(userContentSummarySchema), canReview: z.boolean() });
export type UserContentList = z.infer<typeof userContentListSchema>;

export const userContentDetailSchema = userContentSummarySchema.extend({ files: z.array(z.object({ path: z.string(), content: z.string() })) });
export type UserContentDetail = z.infer<typeof userContentDetailSchema>;

export const userContentReviewSchema = z.strictObject({
  version: z.number().int().positive(),
  decision: z.enum(['approved', 'rejected']),
  reason: z.string().trim().max(USER_CONTENT_LIMITS.maxReason).optional(),
});

export const saveTemplateSchema = z.strictObject({ name: userContentNameSchema, when: userContentWhenSchema.optional() });

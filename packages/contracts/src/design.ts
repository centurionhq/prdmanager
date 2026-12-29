/**
 * Design (SDD-141; PRD-046 phase 2): kinds, the limits of a design's files, its revisions and the states of
 * its generation jobs.
 */
import { z } from 'zod';

/** PRD-046 R4.2. */
/** How many screens one preview request may ask the addresses of (WO-1127). */
export const DESIGN_PREVIEW_PATHS_MAX = 50;

export const designKindSchema = z.enum(['web_prototype', 'mobile_app', 'wireframe', 'dashboard', 'landing', 'document', 'deck', 'graphic', 'email']);
export type DesignKind = z.infer<typeof designKindSchema>;

export const DESIGN_LIMITS = {
  maxFiles: 50,
  maxFileBytes: 1024 * 1024,
  maxTotalBytes: 5 * 1024 * 1024,
  /** Every version ever written is kept, for restoring: this bounds what one design can pile up. */
  maxVersionBytes: 50 * 1024 * 1024,
  maxPathLength: 200,
  maxPathDepth: 6,
} as const;

/** Text files only, and never a script: a design's scripts do not run (ADR-013 D4). */
export const DESIGN_FILE_EXTENSIONS = ['html', 'css', 'svg', 'md', 'json', 'txt'] as const;

const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;

/** A relative path inside a design. No segment starts with a dot, so none can be `.`, `..` or hidden. */
export function isDesignPath(path: string): boolean {
  if (path.length > DESIGN_LIMITS.maxPathLength) return false;
  const segments = path.split('/');
  if (segments.length > DESIGN_LIMITS.maxPathDepth || !segments.every((segment) => SEGMENT.test(segment))) return false;
  const name = segments[segments.length - 1]!;
  return DESIGN_FILE_EXTENSIONS.some((extension) => name.endsWith(`.${extension}`));
}

export const designPathSchema = z.string().refine(isDesignPath, `a relative path of letters, digits, "_", "-" and ".", ending in ${DESIGN_FILE_EXTENSIONS.join(', ')}`);

const idSchema = z.string().min(1).max(100);
export const designTitleSchema = z.string().min(1).max(200);
const countSchema = z.number().int().nonnegative();

/** Which document a design illustrates, set by hand (SDD-168 D7); `null` takes it off any. */
export const designDocumentLinkSchema = z.strictObject({
  docId: z.string().regex(/^[A-Z]{2,3}-\d{3,9}$/).nullable(),
  sectionAnchor: z.string().max(200).nullable().optional(),
});
export type DesignDocumentLink = z.infer<typeof designDocumentLinkSchema>;

/** Approving what a document's designs look like now (SDD-168 D6): one of them, or all. */
export const designPinRequestSchema = z.strictObject({ designId: z.uuid().optional() });

/** What whoever builds reads of a design: the revision its published document holds approved (SDD-168). */
export const designApprovalSchema = z.object({
  revision: z.number().int().positive(),
  approvedAt: z.string(),
  approvedByName: z.string(),
  /** The published version of the document it was approved with. */
  documentVersion: z.number().int().positive(),
  designSystem: z.string().nullable(),
});
export type DesignApproval = z.infer<typeof designApprovalSchema>;

/** One design as a publication or an approval would leave it pinned. */
export const designPinCandidateSchema = z.object({
  designId: z.uuid(),
  title: designTitleSchema,
  /** The last finished revision. */
  revision: z.number().int().positive(),
  /** A generation is writing the next one, which is left out. */
  generating: z.boolean(),
  screens: z.number().int().nonnegative(),
  sectionAnchor: z.string().max(200).nullable(),
  designSystem: z.string().nullable(),
});
export type DesignPinCandidate = z.infer<typeof designPinCandidateSchema>;

/** `GET .../documents/:docId/design-pins`: what publishing now would pin, and what has nothing to pin yet. */
export const designPinPreviewSchema = z.object({
  designs: z.array(designPinCandidateSchema),
  skipped: z.array(designTitleSchema),
});
export type DesignPinPreview = z.infer<typeof designPinPreviewSchema>;

/** The kinds whose publication approves their designs; an SDD or ADR pins nothing. */
export const DESIGN_PINNING_KINDS = ['MRD', 'BC', 'PRD', 'FR'] as const;

export const designProjectSchema = z.object({
  id: idSchema,
  title: designTitleSchema,
  kind: designKindSchema,
  /** A design may exist without a document, and may illustrate one of its sections (R4.5). */
  documentId: idSchema.nullable(),
  docId: idSchema.nullable(),
  sectionAnchor: z.string().max(200).nullable(),
  /** The number of the last revision; 0 before the first. */
  revision: countSchema,
  /** `null` when its document holds no approved version of it. */
  approval: designApprovalSchema.nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type DesignProject = z.infer<typeof designProjectSchema>;

export const designFileSchema = z.object({ path: designPathSchema, version: z.number().int().positive(), bytes: countSchema });
export type DesignFile = z.infer<typeof designFileSchema>;

export const designRevisionOriginSchema = z.enum(['agent', 'manual', 'restore']);
export type DesignRevisionOrigin = z.infer<typeof designRevisionOriginSchema>;

export const designRevisionSchema = z.object({
  number: z.number().int().positive(),
  origin: designRevisionOriginSchema,
  /** What was asked, or what changed (R12.1). */
  summary: z.string().max(500),
  createdBy: idSchema,
  createdAt: z.string(),
  files: z.array(designFileSchema).max(DESIGN_LIMITS.maxFiles),
});
export type DesignRevision = z.infer<typeof designRevisionSchema>;

export const designJobStatusSchema = z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled']);
export type DesignJobStatus = z.infer<typeof designJobStatusSchema>;

export function isDesignJobFinished(status: DesignJobStatus): boolean {
  return status === 'succeeded' || status === 'failed' || status === 'cancelled';
}

export const designJobSchema = z.object({
  id: idSchema,
  designId: idSchema,
  status: designJobStatusSchema,
  attempt: countSchema,
  /** 1 is next to run; `null` once it is no longer queued. */
  queuePosition: z.number().int().positive().nullable(),
  errorCode: z.string().max(100).nullable(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
});
export type DesignJob = z.infer<typeof designJobSchema>;

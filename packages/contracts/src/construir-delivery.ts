/**
 * The cards and events of handing designs to whoever builds (SDD-168; canvas `Construir-Entrega*.dc.html`):
 * asked in the chat, confirmed with a button. Part of `construir.ts`, apart for its size.
 */
import { z } from 'zod';
import { designPathSchema, designPinCandidateSchema, designTitleSchema } from './design.js';

const idSchema = z.string().min(1).max(100);
const docIdSchema = z.string().regex(/^[A-Z]{2,3}-\d{3,9}$/);
const revisionSchema = z.number().int().positive();
const sectionSchema = z.string().min(1).max(200);

const base = { id: idSchema, kind: z.literal('confirm'), title: designTitleSchema };

export const linkDesignCardSchema = z.object({ ...base, action: z.literal('link_design'), designId: z.uuid(), docId: docIdSchema, sectionAnchor: sectionSchema.optional() });

export const unlinkDesignCardSchema = z.object({
  ...base,
  action: z.literal('unlink_design'),
  designId: z.uuid(),
  docId: docIdSchema,
  /** The approval that stays on record. */
  approved: z.object({ revision: revisionSchema, approvedAt: z.string() }).optional(),
});

export const publishDocumentCardSchema = z.object({
  ...base,
  action: z.literal('publish_document'),
  docId: docIdSchema,
  /** What the person is shown is what gets published (WO-160). */
  versionId: idSchema,
  contentHash: z.string().min(1).max(200),
  designs: z.array(designPinCandidateSchema).min(1),
  skipped: z.array(designTitleSchema),
  /** The design system and tokens they were seen with: under others, the click is refused. */
  systemStamp: z.string().min(1).max(100),
});

export const approveDesignsCardSchema = z.object({
  ...base,
  action: z.literal('approve_designs'),
  docId: docIdSchema,
  designs: z
    .array(
      designPinCandidateSchema.extend({
        /** The approved revision this one takes the place of, and what changed since. */
        replaces: revisionSchema.optional(),
        changes: z.object({ modified: z.number().int().nonnegative(), added: z.number().int().nonnegative(), removed: z.number().int().nonnegative() }).optional(),
      }),
    )
    .min(1),
  systemStamp: z.string().min(1).max(100),
});

/** Says why there is no button (state 11 of the drawing). */
export const approvalDeniedCardSchema = z.object({ ...base, action: z.literal('approval_denied'), approved: revisionSchema.nullable() });

export const designDeliveryCardSchemas = [linkDesignCardSchema, unlinkDesignCardSchema, publishDocumentCardSchema, approveDesignsCardSchema, approvalDeniedCardSchema] as const;

export type LinkDesignCard = z.infer<typeof linkDesignCardSchema>;
export type UnlinkDesignCard = z.infer<typeof unlinkDesignCardSchema>;
export type PublishDocumentCard = z.infer<typeof publishDocumentCardSchema>;
export type ApproveDesignsCard = z.infer<typeof approveDesignsCardSchema>;
export type ApprovalDeniedCard = z.infer<typeof approvalDeniedCardSchema>;

/** The agent lays the approved revision of a design beside the current one (state 10). */
export const designApprovalCompareEventSchema = z.object({
  type: z.literal('design_approval_compare'),
  designId: z.uuid(),
  approved: revisionSchema,
  current: revisionSchema,
  screens: z.array(z.object({ path: designPathSchema, change: z.enum(['modified', 'added', 'removed']) })),
  tokensChanged: z.boolean(),
  designSystem: z.string().nullable(),
});
export type DesignApprovalCompare = Omit<z.infer<typeof designApprovalCompareEventSchema>, 'type'>;

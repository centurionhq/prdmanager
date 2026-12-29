/**
 * Comments on a design (PRD-046 R11, SDD-142, WO-957..959): on an element, a point or an area, with an author
 * and a status. Where the anchor stands against the screen as it is now is worked out, never stored.
 */
import { z } from 'zod';
import { deckSlideIdSchema } from './deck.js';
import { designElementIdSchema } from './design-patch.js';
import { designPathSchema } from './design.js';

export const DESIGN_COMMENT_MAX = 4_000;
export const DESIGN_COMMENTS_SEND_MAX = 20;

/** A fraction of the screen, or of the element when the point or area belongs to one. */
const fraction = z.number().min(0).max(1);

export const designCommentAnchorSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('element'), elementId: designElementIdSchema }),
  z.strictObject({ type: z.literal('point'), x: fraction, y: fraction, elementId: designElementIdSchema.optional(), slideId: deckSlideIdSchema.optional() }),
  z.strictObject({ type: z.literal('area'), x: fraction, y: fraction, width: fraction, height: fraction, elementId: designElementIdSchema.optional(), slideId: deckSlideIdSchema.optional() }),
]);
export type DesignCommentAnchor = z.infer<typeof designCommentAnchorSchema>;

export const designAnchorStateSchema = z.enum(['current', 'moved', 'outdated', 'lost']);
export type DesignAnchorState = z.infer<typeof designAnchorStateSchema>;

export const designCommentStatusSchema = z.enum(['open', 'resolved']);
export type DesignCommentStatus = z.infer<typeof designCommentStatusSchema>;

const bodySchema = z.string().trim().min(1).max(DESIGN_COMMENT_MAX);
const screenSchema = designPathSchema.refine((path) => path.endsWith('.html'), 'a screen');

export const createDesignCommentSchema = z.strictObject({ path: screenSchema, anchor: designCommentAnchorSchema, body: bodySchema });
export type CreateDesignComment = z.infer<typeof createDesignCommentSchema>;

export const updateDesignCommentSchema = z.strictObject({ status: designCommentStatusSchema });

/** Comments sent together to the designer (R11.2): all of them or none. */
export const sendDesignCommentsSchema = z.strictObject({ commentIds: z.array(z.uuid()).min(1).max(DESIGN_COMMENTS_SEND_MAX) });

export const designCommentSchema = z.object({
  id: z.string(),
  path: screenSchema,
  anchor: designCommentAnchorSchema,
  anchorState: designAnchorStateSchema,
  body: z.string(),
  status: designCommentStatusSchema,
  authorId: z.string(),
  authorName: z.string(),
  createdAt: z.string(),
  resolvedAt: z.string().nullable(),
  resolvedBy: z.string().nullable(),
});
export type DesignComment = z.infer<typeof designCommentSchema>;

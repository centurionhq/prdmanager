/**
 * The cards of one's own skills and templates (SDD-154, PRD-046 R15.5 and R13.4; canvas
 * `Construir-Catalogo-Propio.dc.html`): nothing is saved or approved until the person's click.
 */
import { z } from 'zod';
import { USER_CONTENT_LIMITS, userContentTypeSchema } from './catalog.js';
import { designKindSchema } from './design.js';

const confirm = { id: z.string().min(1).max(100), kind: z.literal('confirm'), title: z.string().min(1).max(USER_CONTENT_LIMITS.maxName) };

export const saveContentCardSchema = z.object({
  ...confirm,
  action: z.literal('save_user_content'),
  contentType: userContentTypeSchema,
  when: z.string().min(1).max(USER_CONTENT_LIMITS.maxWhen),
  kinds: z.array(designKindSchema),
  /** The names of what will be copied. */
  files: z.array(z.string().max(300)),
  /** Either the files attached to the conversation, or the design whose screen is copied. */
  attachmentIds: z.array(z.uuid()).max(USER_CONTENT_LIMITS.maxFiles),
  designId: z.uuid().optional(),
});
export type SaveContentCard = z.infer<typeof saveContentCardSchema>;

export const reviewContentCardSchema = z.object({
  ...confirm,
  action: z.literal('review_user_content'),
  contentId: z.uuid(),
  contentType: userContentTypeSchema,
  version: z.number().int().positive(),
});
export type ReviewContentCard = z.infer<typeof reviewContentCardSchema>;

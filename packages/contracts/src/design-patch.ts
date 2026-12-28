/**
 * The closed set of changes a person makes to a design by hand (PRD-046 R9, SDD-142, WO-948): each names an
 * element by its `data-cn-id`. No operation takes HTML.
 */
import { z } from 'zod';

export const designElementIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

const textSchema = z.string().max(100_000);
/** An image can travel inside the address itself. */
const urlSchema = z.string().max(1024 * 1024);
const valueSchema = z.string().max(2_000);
const nameSchema = z.string().min(1).max(100);
const bounded = <T extends z.ZodType>(value: T) => z.record(nameSchema, value).refine((record) => Object.keys(record).length <= 50, 'at most 50 at a time');
const id = designElementIdSchema;
/** The HTML that may take an element's place (SDD-161): what one call of the agent can write. */
export const DESIGN_REPLACE_HTML_MAX = 40_000;

export const designPatchSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('set-text'), id, value: textSchema }),
  z.strictObject({ kind: z.literal('set-link'), id, href: urlSchema, text: textSchema.optional() }),
  z.strictObject({ kind: z.literal('set-image'), id, src: urlSchema, alt: valueSchema }),
  /** `''` removes the declaration. */
  z.strictObject({ kind: z.literal('set-style'), id, styles: bounded(valueSchema) }),
  /** `null` removes the attribute. */
  z.strictObject({ kind: z.literal('set-attributes'), id, attributes: bounded(valueSchema.nullable()) }),
  z.strictObject({ kind: z.literal('remove'), id }),
  z.strictObject({ kind: z.literal('move'), id, targetId: id, position: z.enum(['before', 'after', 'inside']) }),
  /** The one operation that takes HTML: a single element, which the server checks before it goes in. */
  z.strictObject({ kind: z.literal('replace-element'), id, html: z.string().min(1).max(DESIGN_REPLACE_HTML_MAX) }),
]);
export type DesignPatchOperation = z.infer<typeof designPatchSchema>;

export const designPatchKindSchema = z.enum(['set-text', 'set-link', 'set-image', 'set-style', 'set-attributes', 'remove', 'move', 'replace-element']);

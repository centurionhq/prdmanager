/**
 * Locked elements of a design screen (SDD-163, WO-1171): a person locks one, and from then on no write may
 * change or remove it until a person unlocks it.
 */
import { z } from 'zod';
import { designElementIdSchema } from './design-patch.js';
import { designPathSchema } from './design.js';

export const DESIGN_LOCKS_MAX = 200;

export const designLockTargetSchema = z.strictObject({
  path: designPathSchema.refine((path) => path.endsWith('.html'), 'a screen'),
  elementId: designElementIdSchema,
});
export type DesignLockTarget = z.infer<typeof designLockTargetSchema>;

export const designLockSchema = z.object({
  path: designPathSchema,
  elementId: designElementIdSchema,
  lockedBy: z.string(),
  lockedByName: z.string(),
  lockedAt: z.string(),
});
export type DesignLock = z.infer<typeof designLockSchema>;

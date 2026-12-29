/**
 * The requests of editing a design by hand (PRD-046 R9.5, SDD-142, WO-949): closed operations over one
 * screen, made against the version of it the person was looking at, and undo and redo over its revisions.
 */
import { z } from 'zod';
import { designPatchSchema } from './design-patch.js';
import { designVariableChangesSchema } from './design-target.js';
import { designPathSchema } from './design.js';

export const DESIGN_EDIT_MAX_OPERATIONS = 50;

export const designEditRequestSchema = z.strictObject({
  path: designPathSchema.refine((path) => path.endsWith('.html'), 'a screen'),
  expectedVersion: z.number().int().positive(),
  operations: z.array(designPatchSchema).min(1).max(DESIGN_EDIT_MAX_OPERATIONS),
});
export type DesignEditRequest = z.infer<typeof designEditRequestSchema>;

export const designStepRequestSchema = z.strictObject({ expectedRevision: z.number().int().nonnegative() });
export type DesignStepRequest = z.infer<typeof designStepRequestSchema>;

/** A shared style changed by hand, for every screen of the design at once (SDD-142 F3-10, WO-956). */
export const designTweakRequestSchema = z.strictObject({ expectedRevision: z.number().int().nonnegative(), changes: designVariableChangesSchema });
export type DesignTweakRequest = z.infer<typeof designTweakRequestSchema>;

export const designTweakResultSchema = z.object({ revision: z.number().int().nonnegative(), screens: z.array(z.string()), files: z.array(z.string()) });
export type DesignTweakResult = z.infer<typeof designTweakResultSchema>;

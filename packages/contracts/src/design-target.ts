/**
 * What a Construir message points at on the canvas, and what a turn says about the design it changes
 * (SDD-161, SDD-162; WO-1160). The model never chooses any of these ids.
 */
import { z } from 'zod';
import { designElementIdSchema, designPatchKindSchema } from './design-patch.js';
import { DESIGN_LIMITS, designPathSchema } from './design.js';

const screenSchema = designPathSchema.refine((path) => path.endsWith('.html'), 'a screen');
const screensSchema = z.array(screenSchema).max(DESIGN_LIMITS.maxFiles);
const countSchema = z.number().int().nonnegative();

/** No element: the request is about the whole design, such as a style its screens share. */
export const designScopeTargetSchema = z.strictObject({ designId: z.uuid() });
export type DesignScopeTarget = z.infer<typeof designScopeTargetSchema>;

export const designElementTargetSchema = z.strictObject({ designId: z.uuid(), path: screenSchema, elementId: designElementIdSchema });
export type DesignElementTarget = z.infer<typeof designElementTargetSchema>;

/** Both are strict, so half an element is refused rather than read as the whole design. */
export const construirTargetSchema = z.union([designElementTargetSchema, designScopeTargetSchema]);
export type ConstruirTarget = z.infer<typeof construirTargetSchema>;

export const DESIGN_VARIABLES_MAX_CHANGES = 20;
export const DESIGN_VARIABLE_VALUE_MAX_LENGTH = 200;

/** A CSS custom property. What a value may be is the server's grammar. */
export const designVariableNameSchema = z.string().regex(/^--[A-Za-z0-9_-]{1,64}$/);
export const designVariableChangeSchema = z.strictObject({ name: designVariableNameSchema, value: z.string().min(1).max(DESIGN_VARIABLE_VALUE_MAX_LENGTH) });
export type DesignVariableChange = z.infer<typeof designVariableChangeSchema>;
export const designVariableChangesSchema = z
  .array(designVariableChangeSchema)
  .min(1)
  .max(DESIGN_VARIABLES_MAX_CHANGES)
  .refine((changes) => new Set(changes.map((change) => change.name)).size === changes.length, 'each variable once');

export const construirDesignProgressSchema = z.object({
  designId: z.uuid(),
  /** `stopped`: the person stopped the turn before anything was written. */
  status: z.enum(['working', 'done', 'stopped', 'failed']),
  screens: screensSchema,
  /** The element being changed, when the request is about one (SDD-161); its screen is in `screens`. */
  elementId: designElementIdSchema.optional(),
});
export type ConstruirDesignProgress = z.infer<typeof construirDesignProgressSchema>;

/** One change of a design by the agent, as one revision. */
export const construirDesignEditSchema = z.object({
  designId: z.uuid(),
  revision: z.number().int().positive(),
  /** The screens that show the change. */
  screens: screensSchema,
  /** `previous` has every value the screens had, when they differed. */
  variables: z.array(z.object({ name: designVariableNameSchema, value: z.string(), previous: z.array(z.string()) })).max(DESIGN_VARIABLES_MAX_CHANGES),
  /** Where a previous value is written out instead of through the variable, so it did not change. */
  literals: z.array(z.object({ value: z.string(), count: countSchema })),
  /** A change of one element (SDD-161): which, what the screen's version became and what was done to it. */
  element: z
    .strictObject({
      path: screenSchema,
      elementId: designElementIdSchema,
      version: z.number().int().positive(),
      summary: z.string().max(500),
      changes: z.array(designPatchKindSchema).min(1),
    })
    .optional(),
  /** A change of a screen's source, asked in the chat (WO-955). */
  source: z.strictObject({ path: screenSchema, summary: z.string().max(500) }).optional(),
  /** A change of a deck's slides (SDD-154 F5-23): what was done, to which, and the comments it left with no place. */
  slides: z.strictObject({ action: z.enum(['move', 'duplicate', 'delete']), title: z.string().max(200), number: z.number().int().positive(), lostComments: countSchema }).optional(),
});
export type ConstruirDesignEdit = z.infer<typeof construirDesignEditSchema>;

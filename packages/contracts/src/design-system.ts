/**
 * A design system a project owns (PRD-046 R10, SDD-153, WO-1000): rules, typed tokens, sample components,
 * voice and image rules. Every change is a new version; a version is a draft until a person approves it.
 */
import { z } from 'zod';
import { isTokenValue, type TokenKind } from './design-token-grammar.js';

export const DESIGN_SYSTEM_LIMITS = { tokensPerGroup: 100, valueChars: 200, textChars: 20_000, notesChars: 5_000, components: 40, markupChars: 20_000 } as const;

export const designTokenNameSchema = z.string().regex(/^--[a-z][a-z0-9-]{0,63}$/);
/** Goes in a list or a heading of the agent's prompt, so it cannot start a line of its own. */
const oneLine = (max: number) => z.string().max(max).regex(/^[^\p{Cc}\u2028\u2029]*$/u);

const tokenValue = (kind: TokenKind) => z.string().refine((value) => isTokenValue(kind, value), `not a ${kind} value`);

const tokenGroup = (kind: TokenKind) =>
  z
    .record(designTokenNameSchema, tokenValue(kind))
    .refine((group) => Object.keys(group).length <= DESIGN_SYSTEM_LIMITS.tokensPerGroup, `at most ${DESIGN_SYSTEM_LIMITS.tokensPerGroup} tokens`);

export const designTokensSchema = z.strictObject({
  color: z.strictObject({ light: tokenGroup('color'), dark: tokenGroup('color') }),
  typography: tokenGroup('typography'),
  spacing: tokenGroup('spacing'),
  radius: tokenGroup('radius'),
  shadow: tokenGroup('shadow'),
});
export type DesignTokens = z.infer<typeof designTokensSchema>;

export const designSystemComponentSchema = z.strictObject({
  name: z.string().regex(/^[a-z][a-z0-9-]{0,59}$/),
  description: oneLine(200),
  markup: z.string().max(DESIGN_SYSTEM_LIMITS.markupChars),
});
export type DesignSystemComponent = z.infer<typeof designSystemComponentSchema>;

export const designSystemDocumentSchema = z.strictObject({
  name: oneLine(80).min(1),
  category: oneLine(60),
  rules: z.string().max(DESIGN_SYSTEM_LIMITS.textChars),
  voice: z.string().max(DESIGN_SYSTEM_LIMITS.notesChars),
  imageRules: z.string().max(DESIGN_SYSTEM_LIMITS.notesChars),
  tokens: designTokensSchema,
  components: z
    .array(designSystemComponentSchema)
    .max(DESIGN_SYSTEM_LIMITS.components)
    .refine((components) => new Set(components.map((c) => c.name)).size === components.length, 'each component once'),
});
export type DesignSystemDocument = z.infer<typeof designSystemDocumentSchema>;

export const designSystemStatusSchema = z.enum(['draft', 'approved']);
export type DesignSystemStatus = z.infer<typeof designSystemStatusSchema>;

export const designSystemOriginSchema = z.strictObject({
  kind: z.enum(['shipped', 'manual', 'conversation', 'files', 'import']),
  ref: z.string().max(200).optional(),
});
export type DesignSystemOrigin = z.infer<typeof designSystemOriginSchema>;

export const designSystemRecordSchema = z.object({
  id: z.string().min(1).max(100),
  name: z.string(),
  category: z.string(),
  version: z.number().int().positive(),
  status: designSystemStatusSchema,
  origin: designSystemOriginSchema,
  /** The last version a person approved: the one the project can design with. */
  approvedVersion: z.number().int().positive().nullable(),
  document: designSystemDocumentSchema,
  updatedAt: z.string(),
});
export type DesignSystemRecord = z.infer<typeof designSystemRecordSchema>;

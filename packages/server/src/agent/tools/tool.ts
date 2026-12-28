/**
 * `AgentTool<TInput>` (WO-169): the shape every tool in `./read-document.ts` etc. implements. `inputSchema`
 * is both the runtime validator for the model's own (untrusted — SDD-009 §Seguridad) JSON arguments and,
 * via zod 4's native `z.toJSONSchema`, the schema advertised to the provider (`./index.ts`).
 */
import type { z } from 'zod';
import type { PermissionAction } from '@prdm/contracts';
import { TOOL_OUTPUT_MAX_BYTES, type AgentToolContext } from './context.js';

/** ADR-012 D11: what the dispatcher (`./index.ts`) and the loop enforce for every tool. */
export interface AgentToolDeclaration {
  /** Creates or changes something: refused while the context's document is frozen. */
  writes: boolean;
  /** Re-read for the caller on every call. */
  permission: PermissionAction;
  maxOutputBytes: number;
  /** A successful call ends the turn with `awaiting_user` (ADR-012 D5). */
  terminal: boolean;
}

export const READ_ONLY_DECLARATION: AgentToolDeclaration = { writes: false, permission: 'view', maxOutputBytes: TOOL_OUTPUT_MAX_BYTES, terminal: false };

export interface AgentTool<TInput = unknown> extends AgentToolDeclaration {
  name: string;
  description: string;
  inputSchema: z.ZodType<TInput>;
  execute(ctx: AgentToolContext, input: TInput): Promise<unknown>;
}

/** Strips zod's own `$schema` metadata key — noise for a provider's `tools[].function.parameters`, which
 * only ever wants the bare JSON Schema object itself. */
export function toJsonSchemaParameters(schema: z.ZodType): Record<string, unknown> {
  const jsonSchema = schema.toJSONSchema?.() as Record<string, unknown> | undefined;
  if (!jsonSchema) throw new Error('schema does not support toJSONSchema');
  const { $schema: _drop, ...rest } = jsonSchema;
  return rest;
}

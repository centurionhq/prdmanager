/**
 * `propose_variants` and `propose_variant_choice` (PRD-046 R4.8, WO-966): confirmation cards. The variants are
 * generated, and one of them kept, only by the person's click.
 */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { CONSTRUIR_BRIEF_MAX_LENGTH, CONSTRUIR_VARIANTS_MAX, construirTitleSchema, construirVariantSchema, designKindSchema } from '@prdm/contracts';
import { createTenantDb } from '@prdm/db';
import { parseVariantTitle } from '../../design/variants.js';
import { openCard } from '../construir/open-card.js';
import { AgentToolError, TOOL_OUTPUT_MAX_BYTES, type AgentToolContext } from './context.js';
import type { AgentTool } from './tool.js';

async function ownDesign(ctx: AgentToolContext, designId: string) {
  const design = await createTenantDb(ctx.pool).forOrg(ctx.orgId).designs.findById(designId);
  if (!design || design.projectId !== ctx.project.id || design.conversationId !== ctx.conversationId) {
    throw new AgentToolError('unknown_design', 'this conversation has no design with that id');
  }
  return design;
}

const proposeSchema = z.object({
  title: construirTitleSchema,
  designKind: designKindSchema,
  brief: z.string().min(1).max(CONSTRUIR_BRIEF_MAX_LENGTH),
  variants: z.array(construirVariantSchema).min(2).max(CONSTRUIR_VARIANTS_MAX),
  designId: z.uuid().optional(),
  sectionAnchor: z.string().min(1).max(200).optional(),
});

export const proposeVariantsTool: AgentTool<z.infer<typeof proposeSchema>> = {
  name: 'propose_variants',
  writes: false,
  permission: 'edit_document',
  maxOutputBytes: TOOL_OUTPUT_MAX_BYTES,
  terminal: true,
  description:
    'Proposes generating 2 or 3 variants of a design (with designId, of one of this conversation) and ends your turn: the person confirms it with a button. "brief" is what all of them must do; each variant adds its own.',
  inputSchema: proposeSchema,
  async execute(ctx, input) {
    const title = input.designId ? (await ownDesign(ctx, input.designId)).title : input.title;
    await openCard(ctx, { id: randomUUID(), kind: 'confirm', action: 'generate_variants', ...input, title });
    return { proposed: input.variants.length, status: 'waiting for the person to confirm' };
  },
};

const choiceSchema = z.object({ designIds: z.array(z.uuid()).min(2).max(CONSTRUIR_VARIANTS_MAX), baseDesignId: z.uuid().optional() });

export const proposeVariantChoiceTool: AgentTool<z.infer<typeof choiceSchema>> = {
  name: 'propose_variant_choice',
  writes: false,
  permission: 'edit_document',
  maxOutputBytes: TOOL_OUTPUT_MAX_BYTES,
  terminal: true,
  description: 'Leaves the card that keeps one of the variants of this conversation (baseDesignId: the design they started from, if any) and ends your turn.',
  inputSchema: choiceSchema,
  async execute(ctx, input) {
    const variants = [];
    for (const designId of new Set(input.designIds)) {
      const design = await ownDesign(ctx, designId);
      const variant = parseVariantTitle(design.title);
      if (!variant) throw new AgentToolError('not_a_variant', 'that design is not a variant');
      variants.push({ designId, ...variant });
    }
    if (variants.length < 2) throw new AgentToolError('not_enough_variants', 'name at least two variants');
    variants.sort((a, b) => a.letter.localeCompare(b.letter));
    const title = input.baseDesignId ? (await ownDesign(ctx, input.baseDesignId)).title : variants[0]!.base;
    await openCard(ctx, {
      id: randomUUID(),
      kind: 'confirm',
      action: 'choose_variant',
      title,
      variants: variants.map(({ designId, name }) => ({ designId, name })),
      ...(input.baseDesignId ? { baseDesignId: input.baseDesignId } : {}),
    });
    return { proposed: variants.length, title, status: 'waiting for the person to choose' };
  },
};

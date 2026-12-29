/**
 * `edit_design_system` (SDD-153, WO-1014): proposes changes to a design system. A draft is written on the
 * version read (compare-and-swap, undone from its history); an approved or shipped one is left as it is and a
 * draft copy takes the changes. The person confirms either with a card.
 */
import { randomUUID } from 'node:crypto';
import { designSystemChangesSchema, type DesignSystemOperation } from '@prdm/contracts';
import { z } from 'zod';
import type { DesignSystemCatalog } from '../../design/system-catalog.js';
import { openCard } from '../construir/open-card.js';
import { AgentToolError, TOOL_OUTPUT_MAX_BYTES } from './context.js';
import { assertWritable, requireSystem } from './design-system-shared.js';
import type { AgentTool } from './tool.js';

const inputSchema = z.object({
  systemId: z.string().max(100),
  changes: designSystemChangesSchema.refine((changes) => Object.keys(changes).length > 0, 'say what to change'),
});

export function editDesignSystemTool(catalog: DesignSystemCatalog): AgentTool<z.infer<typeof inputSchema>> {
  return {
    name: 'edit_design_system',
    writes: false,
    permission: 'edit_document',
    maxOutputBytes: TOOL_OUTPUT_MAX_BYTES,
    terminal: true,
    description:
      'Proposes changes to the tokens (color light and dark, typography, spacing, radius, shadow), name, rules, voice or image rules of systemId, with a card the person confirms, and ends your turn. Name only what changes; token names start with "--". An approved system is not written in place: the card offers a draft copy with the changes.',
    inputSchema,
    async execute(ctx, { systemId, changes }) {
      const system = await requireSystem(catalog, ctx, systemId);
      if (!system.document) throw new AgentToolError('not_editable', 'that design system cannot be edited');
      assertWritable(system.document, changes);
      const change: DesignSystemOperation =
        system.status === 'approved'
          ? { operation: 'duplicate', systemId: system.id, changes }
          : { operation: 'edit', systemId: system.id, version: system.version, changes };
      await openCard(ctx, { id: randomUUID(), kind: 'confirm', action: 'design_system', title: system.name, change });
      return { proposed: change.operation, title: system.name, status: 'waiting for the person to confirm' };
    },
  };
}

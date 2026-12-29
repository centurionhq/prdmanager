/**
 * `show_design_system` (SDD-153, canvas `Construir-Sistema*.dc.html`): puts the catalog, one system, its
 * history or its exported file on the canvas. It writes nothing, so there is no card.
 */
import { designSystemExportFormatSchema, type DesignSystemView } from '@prdm/contracts';
import { z } from 'zod';
import type { DesignSystemCatalog } from '../../design/system-catalog.js';
import { AgentToolError, type AgentToolContext } from './context.js';
import { requireSystem } from './design-system-shared.js';
import { READ_ONLY_DECLARATION, type AgentTool } from './tool.js';

const inputSchema = z.object({
  view: z.enum(['catalog', 'system', 'history', 'export']),
  systemId: z.string().max(100).optional(),
  query: z.string().max(100).optional(),
  format: designSystemExportFormatSchema.optional(),
});

export function showDesignSystemTool(catalog: DesignSystemCatalog): AgentTool<z.infer<typeof inputSchema>> {
  return {
    name: 'show_design_system',
    ...READ_ONLY_DECLARATION,
    description:
      'Shows on the canvas: view "catalog" (all the design systems, filtered by query), "system" (open one to look at or edit), "history" (its versions, only of a system of the project) or "export" (its file: json, css, tailwind or zip; the person downloads or copies it). All but the catalog need systemId.',
    inputSchema,
    async execute(ctx: AgentToolContext, { view, systemId, query, format = 'css' }) {
      let shown: DesignSystemView;
      if (view === 'catalog') shown = { view, ...(query ? { query } : {}) };
      else {
        const system = await requireSystem(catalog, ctx, systemId);
        const { id, name, version } = system;
        if (view === 'history' && system.source !== 'project') throw new AgentToolError('no_history', 'a shipped design system has no versions of this project');
        if (view === 'export' && !system.document) throw new AgentToolError('not_exportable', 'this design system cannot be exported');
        shown = view === 'export' ? { view, id, name, version, format } : { view, id, name };
      }
      ctx.emit?.({ type: 'design_system', view: shown });
      return { shown: view, ...(shown.view === 'catalog' ? {} : { systemId: shown.id, name: shown.name }) };
    },
  };
}

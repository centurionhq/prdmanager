/** `read_design_system` (SDD-141; WO-939): the project's active design system, and one component's markup. */
import { z } from 'zod';
import { createTenantDb } from '@prdm/db';
import { projectDesignSystem } from '../../design/project-catalog.js';
import type { DesignSystemCatalog } from '../../design/system-catalog.js';
import { AgentToolError, type AgentToolContext } from './context.js';
import { READ_ONLY_DECLARATION, type AgentTool } from './tool.js';

const input = z.object({ component: z.string().max(100).optional() });

export function readDesignSystemTool(catalog: DesignSystemCatalog): AgentTool<z.infer<typeof input>> {
  return {
    name: 'read_design_system',
    ...READ_ONLY_DECLARATION,
    description: 'Lee el design system activo del proyecto: sus reglas, tokens y componentes. Con `component`, el marcado de ese componente.',
    inputSchema: input,
    async execute(ctx: AgentToolContext, { component }) {
      const system = await projectDesignSystem(catalog, createTenantDb(ctx.pool).forOrg(ctx.orgId).designSystems, ctx.project.id);
      if (!system) throw new AgentToolError('no_design_system', 'there is no design system to read');
      if (component === undefined) return { id: system.id, name: system.name, guide: system.guide, components: [...system.components.keys()] };
      const markup = system.components.get(component);
      if (markup === undefined) throw new AgentToolError('unknown_component', `the design system has no component of that name; it has: ${[...system.components.keys()].join(', ')}`);
      return { component, markup };
    },
  };
}

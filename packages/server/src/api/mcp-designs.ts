/** The designs of one project for the remote MCP (SDD-154 F5-24): the same repositories the app reads. */
import type { RemoteDesignsPort, RemoteDesignSummary } from '@prdm/mcp/lib';
import { createTenantDb, type DesignRecord } from '@prdm/db';
import type { Pool } from 'pg';
import { projectDesignSystem } from '../design/project-catalog.js';
import type { DesignSystemCatalog } from '../design/system-catalog.js';
import { toComments } from './design-comments.js';

const summary = (design: DesignRecord): RemoteDesignSummary => ({
  designId: design.id,
  title: design.title,
  kind: design.kind,
  revision: design.revision,
  documentId: design.documentId,
  updatedAt: design.updatedAt.toISOString(),
});

export function createMcpDesigns({ pool, orgId, projectId, catalog }: { pool: Pool; orgId: string; projectId: string; catalog: DesignSystemCatalog }): RemoteDesignsPort {
  const repos = createTenantDb(pool).forOrg(orgId);

  /** A design of this project, or nothing. */
  async function find(designId: string): Promise<DesignRecord | null> {
    const design = await repos.designs.findById(designId);
    return design && design.projectId === projectId ? design : null;
  }

  return {
    list: async () => (await repos.designs.list({ projectId })).map(summary),
    get: async (designId) => {
      const design = await find(designId);
      return design && { ...summary(design), files: (await repos.designs.listFiles(design.id)).map(({ path, version, bytes }) => ({ path, version, bytes })) };
    },
    readFile: async (designId, path) => {
      const design = await find(designId);
      const file = design && (await repos.designs.readFile(design.id, path));
      return file ? { path: file.path, version: file.version, revision: design!.revision, content: file.content } : null;
    },
    designSystem: async (component) => {
      const system = await projectDesignSystem(catalog, repos.designSystems, projectId);
      if (!system) return null;
      if (component === undefined) return { id: system.id, name: system.name, guide: system.guide, components: [...system.components.keys()] };
      const markup = system.components.get(component);
      return markup === undefined ? { unknownComponent: [...system.components.keys()] } : { component, markup };
    },
    comments: async (designId) => {
      const design = await find(designId);
      if (!design) return null;
      const comments = await toComments(repos.designs, design.id, await repos.designComments.list(design.id));
      return comments.map(({ path, authorName, status, anchorState, body, anchor }, index) => ({
        number: index + 1,
        path,
        author: authorName,
        status,
        anchorState,
        body,
        ...('elementId' in anchor && anchor.elementId ? { elementId: anchor.elementId } : {}),
      }));
    },
  };
}

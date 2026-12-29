/**
 * The designs of one project for the remote MCP (SDD-154 F5-24, F5-25): the same repositories the app reads,
 * and the same store its own writes go through, so limits, element ids, locks and versions hold alike.
 */
import { RemoteDesignRefusal, type RemoteDesignsPort, type RemoteDesignSummary, type RemoteDesignWrite } from '@prdm/mcp/lib';
import { createTenantDb, type DesignRecord } from '@prdm/db';
import type { Pool } from 'pg';
import { AgentToolError, type AgentToolContext } from '../agent/tools/context.js';
import { loadSkillCatalog } from '@prdm/design-content';
import { createSkillTools } from '../agent/tools/load-skill.js';
import { withProjectSkills } from '../catalog/user-skills.js';
import { createDesignStore, DesignStoreError, type DesignAuthor, type DesignStore, type DesignWrite } from '../design/store.js';
import { validateDesign } from '../design/validate.js';
import { projectDesignSystem } from '../design/project-catalog.js';
import type { DesignSystemCatalog } from '../design/system-catalog.js';
import { toComments } from './design-comments.js';

let shipped: ReturnType<typeof loadSkillCatalog> | undefined;

const summary = (design: DesignRecord): RemoteDesignSummary => ({
  designId: design.id,
  title: design.title,
  kind: design.kind,
  revision: design.revision,
  documentId: design.documentId,
  updatedAt: design.updatedAt.toISOString(),
});

export function createMcpDesigns({ pool, orgId, projectId, catalog, userId }: { pool: Pool; orgId: string; projectId: string; catalog: DesignSystemCatalog; userId: string }): RemoteDesignsPort {
  const repos = createTenantDb(pool).forOrg(orgId);

  /** A design of this project, or nothing. */
  async function find(designId: string): Promise<DesignRecord | null> {
    const design = await repos.designs.findById(designId);
    return design && design.projectId === projectId ? design : null;
  }

  const store = createDesignStore(pool, orgId);

  /** What rules for it now: the pin of its own document, or of one it was approved with before moving. */
  async function approvedPin(design: DesignRecord) {
    const pins = await repos.designs.currentPins({ projectId, designId: design.id });
    return pins.find((pin) => pin.documentId === design.documentId) ?? pins.sort((a, b) => b.seq! - a.seq!)[0] ?? null;
  }

  async function filesAt(design: DesignRecord, revision: number | undefined) {
    if (revision === undefined) return repos.designs.listFiles(design.id);
    return (await repos.designs.findRevision(design.id, revision))?.files ?? null;
  }

  async function change(designId: string, path: string, verb: string, work: (store: DesignStore, author: DesignAuthor) => Promise<DesignWrite>): Promise<RemoteDesignWrite | null> {
    if (!(await find(designId))) return null;
    // A generation writes the whole design: what is written meanwhile would be lost under it.
    const jobs = await repos.jobs.list({ designId });
    if (jobs.some((job) => job.status === 'queued' || job.status === 'running')) throw new RemoteDesignRefusal('design_busy', 'this design is being generated; try again when it has finished');
    try {
      const { file, revision } = await work(store, { createdBy: userId, origin: 'agent', summary: `mcp: ${verb} ${path}` });
      return { path: file.path, version: file.version, bytes: file.bytes, revision };
    } catch (error: unknown) {
      // A locked element is one of these, with its own code.
      if (error instanceof DesignStoreError) throw new RemoteDesignRefusal(error.code, error.message);
      throw error;
    }
  }

  /** The agent's own skill tools: the same states, pages, fences and refusals. They read nothing of the context. */
  async function skill(load: (tools: ReturnType<typeof createSkillTools>, context: AgentToolContext) => Promise<unknown>): Promise<Record<string, unknown>> {
    // What the project approved is read on each call: an approval or a change counts at once.
    const tools = createSkillTools(async () => withProjectSkills(await (shipped ??= loadSkillCatalog()), await repos.userContent.list(projectId)));
    try {
      return (await load(tools, {} as AgentToolContext)) as Record<string, unknown>;
    } catch (error: unknown) {
      if (error instanceof AgentToolError) throw new RemoteDesignRefusal(error.code, error.message);
      throw error;
    }
  }

  return {
    loadSkill: (id) => skill(([load], context) => load.execute(context, { skill: id })),
    readSkillFile: (input) => skill(([, read], context) => read.execute(context, input)),
    create: async ({ title, kind }) => summary(await repos.designs.create({ projectId, title, kind, createdBy: userId })),
    write: (designId, input) => change(designId, input.path, 'wrote', (writer, author) => writer.writeFile(designId, input, author)),
    patch: (designId, input) => change(designId, input.path, 'patched', (writer, author) => writer.patchFile(designId, input, author)),
    validate: async (designId) => {
      const design = await find(designId);
      if (!design) return null;
      const files = [];
      for (const { path } of await repos.designs.listFiles(design.id)) files.push({ path, content: (await repos.designs.readFile(design.id, path))!.content });
      return validateDesign(files, { kind: design.kind });
    },
    list: async () => (await repos.designs.list({ projectId })).map(summary),
    get: async (designId, revision) => {
      const design = await find(designId);
      const files = design && (await filesAt(design, revision));
      if (!design || !files) return null;
      return {
        ...summary(design),
        revision: revision ?? design.revision,
        currentRevision: design.revision,
        approvedRevision: (await approvedPin(design))?.revision ?? null,
        files: files.map(({ path, version, bytes }) => ({ path, version, bytes })),
      };
    },
    readFile: async (designId, path, revision) => {
      const design = await find(designId);
      if (!design) return null;
      const file = revision === undefined ? await repos.designs.readFile(design.id, path) : await repos.designs.readRevisionFile(design.id, revision, path);
      return file ? { path: file.path, version: file.version, revision: revision ?? design.revision, content: file.content } : null;
    },
    approvedTokens: async (designId, revision) => {
      const design = await find(designId);
      if (!design) return null;
      const pin = revision === undefined ? await approvedPin(design) : await repos.designs.pinOfRevision(design.id, revision);
      if (!pin) return null;
      const { designSystemId, designSystemVersion, tokensCss, pinnedAt } = pin;
      return { designId: design.id, revision: pin.revision, designSystemId, designSystemVersion, approvedAt: pinnedAt.toISOString(), tokensCss };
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

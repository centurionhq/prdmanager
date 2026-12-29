/**
 * The designs of one project for the remote MCP (SDD-154 F5-24, F5-25): the same repositories the app reads,
 * and the same store its own writes go through, so limits, element ids, locks and versions hold alike.
 */
import { RemoteDesignRefusal, type RemoteDesignsPort, type RemoteDesignSummary, type RemoteDesignWrite } from '@prdm/mcp/lib';
import { createTenantDb, type DesignPinRecord, type DesignRecord } from '@prdm/db';
import type { Pool } from 'pg';
import { AgentToolError, type AgentToolContext } from '../agent/tools/context.js';
import { loadSkillCatalog } from '@prdm/design-content';
import { createSkillTools } from '../agent/tools/load-skill.js';
import { withProjectSkills } from '../catalog/user-skills.js';
import { createDesignStore, DesignStoreError, type DesignAuthor, type DesignStore, type DesignWrite } from '../design/store.js';
import { validateDesign } from '../design/validate.js';
import { pinnedDesignSystem } from '../design/pins.js';
import { projectDesignSystem } from '../design/project-catalog.js';
import type { DesignSystemCatalog } from '../design/system-catalog.js';
import { toComments } from './design-comments.js';

let shipped: ReturnType<typeof loadSkillCatalog> | undefined;

export function createMcpDesigns({ pool, orgId, projectId, catalog, userId }: { pool: Pool; orgId: string; projectId: string; catalog: DesignSystemCatalog; userId: string }): RemoteDesignsPort {
  const repos = createTenantDb(pool).forOrg(orgId);

  const documents = repos.forProject(projectId).documents;

  /** What rules for a design among the current pins: the one of its own document; with none associated, the latest. */
  const ruling = (design: DesignRecord, pins: DesignPinRecord[]): DesignPinRecord | null => {
    const own = pins.filter((pin) => pin.designId === design.id);
    if (design.documentId) return own.find((pin) => pin.documentId === design.documentId) ?? null;
    return own.sort((a, b) => b.seq! - a.seq!)[0] ?? null;
  };

  async function summaries(designs: DesignRecord[], pins: DesignPinRecord[]): Promise<RemoteDesignSummary[]> {
    const docIds = new Map<string, string | null>();
    for (const { documentId } of designs) {
      if (documentId && !docIds.has(documentId)) docIds.set(documentId, (await documents.findById(documentId))?.docId ?? null);
    }
    return designs.map((design) => ({
      designId: design.id,
      title: design.title,
      kind: design.kind,
      revision: design.revision,
      documentId: (design.documentId && docIds.get(design.documentId)) || null,
      sectionAnchor: design.sectionAnchor,
      approvedRevision: ruling(design, pins)?.revision ?? null,
      updatedAt: design.updatedAt.toISOString(),
    }));
  }

  const summaryOf = async (design: DesignRecord) => (await summaries([design], await repos.designs.currentPins({ projectId, designId: design.id })))[0]!;

  /** A design of this project, or nothing. */
  async function find(designId: string): Promise<DesignRecord | null> {
    const design = await repos.designs.findById(designId);
    return design && design.projectId === projectId ? design : null;
  }

  const store = createDesignStore(pool, orgId);

  const approvedPin = async (design: DesignRecord) => ruling(design, await repos.designs.currentPins({ projectId, designId: design.id }));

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
    create: async ({ title, kind, documentId }) => {
      const found = documentId === undefined ? undefined : await documents.findByDocId(documentId);
      if (found === null) return null;
      return summaryOf(await repos.designs.create({ projectId, documentId: found?.document.id, title, kind, createdBy: userId }));
    },
    write: (designId, input) => change(designId, input.path, 'wrote', (writer, author) => writer.writeFile(designId, input, author)),
    patch: (designId, input) => change(designId, input.path, 'patched', (writer, author) => writer.patchFile(designId, input, author)),
    validate: async (designId) => {
      const design = await find(designId);
      if (!design) return null;
      const files = [];
      for (const { path } of await repos.designs.listFiles(design.id)) files.push({ path, content: (await repos.designs.readFile(design.id, path))!.content });
      return validateDesign(files, { kind: design.kind });
    },
    list: async (docId) => {
      const found = docId === undefined ? undefined : await documents.findByDocId(docId);
      if (found === null) return null;
      const designs = await repos.designs.list({ projectId, documentId: found?.document.id });
      return summaries(designs, await repos.designs.currentPins({ projectId }));
    },
    get: async (designId, revision) => {
      const design = await find(designId);
      const files = design && (await filesAt(design, revision));
      if (!design || !files) return null;
      return {
        ...(await summaryOf(design)),
        revision: revision ?? design.revision,
        currentRevision: design.revision,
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
    diff: async (designId, from, to) => {
      const design = await find(designId);
      if (!design) return null;
      const toRevision = to ?? design.revision;
      const [before, after] = [await filesAt(design, from), await filesAt(design, toRevision)];
      if (!before || !after) return null;
      const old = new Map(before.map((file) => [file.path, file.version]));
      const present = new Set(after.map((file) => file.path));
      const then = (await repos.designs.pinOfRevision(design.id, from))?.tokensCss;
      // Against the design as it is now, so are its tokens: the design system may have changed under it.
      const now = to === undefined ? ((await pinnedDesignSystem(catalog, repos.designSystems, projectId))?.tokensCss ?? '') : (await repos.designs.pinOfRevision(design.id, to))?.tokensCss;
      return {
        designId: design.id,
        fromRevision: from,
        toRevision,
        added: after.filter((file) => !old.has(file.path)).map((file) => file.path),
        removed: before.filter((file) => !present.has(file.path)).map((file) => file.path),
        modified: after.filter((file) => old.has(file.path) && old.get(file.path) !== file.version).map((file) => file.path),
        tokensChanged: then === undefined || now === undefined ? null : then !== now,
      };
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

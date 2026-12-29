/**
 * The agent's file tools for a design (SDD-141, WO-923; PRD-046 R4.4): list, read in pages, create, append,
 * patch and delete. They reach only the design the turn is working on (`ctx.design`), never one named by the
 * model, and write through the design store, which holds the path rules and the limits.
 */
import { z } from 'zod';
import { createTenantDb, type DesignRecord } from '@prdm/db';
import { listDesignImages } from '../../design/assets.js';
import { createDesignStore, DesignStoreError, ElementLockedError, type DesignAuthor, type DesignStore } from '../../design/store.js';
import { AgentToolError, TOOL_OUTPUT_MAX_BYTES, type AgentToolContext } from './context.js';
import type { AgentTool } from './tool.js';

/** What one call may carry: below the model's own output cap, so a large screen is written in parts (ADR-012 D9). */
export const DESIGN_WRITE_MAX_CHARS = 40_000;
export const DESIGN_READ_MAX_CHARS = 16_000;
/** A page of text, at its worst when escaped as JSON. */
const DESIGN_READ_MAX_BYTES = 100 * 1024;

/** The sentence that used to stand for omitted content: histories that hold it are still replayed. */
const OMITTED_NOTE = /\[ya escrito en [^\]]{0,300}caracteres omitidos/;

const pathSchema = z.string().min(1).max(200);
const versionSchema = z.number().int().positive();
const contentSchema = z.string().max(DESIGN_WRITE_MAX_CHARS);

async function turnDesign(ctx: AgentToolContext): Promise<DesignRecord> {
  if (!ctx.design) throw new AgentToolError('no_design', 'there is no design to work on in this turn');
  const design = await createTenantDb(ctx.pool).forOrg(ctx.orgId).designs.findById(ctx.design.id);
  if (!design || design.projectId !== ctx.project.id) throw new AgentToolError('no_design', 'the design of this turn no longer exists');
  return design;
}

interface Writer {
  store: DesignStore;
  designId: string;
  author: DesignAuthor;
}

function assertIsContent(written: string): void {
  if (OMITTED_NOTE.test(written)) {
    throw new AgentToolError('omitted_note', 'that is a note about content left out of the history, not content; nothing was written. Write the real text, reading the file first if you need it');
  }
}

/** Runs a change on the turn's design, handing the store's refusals to the model as they are. */
async function change<T>(ctx: AgentToolContext, work: (writer: Writer) => Promise<T>): Promise<T> {
  // SDD-144 H-13: nothing is written before the skill's required files were read.
  const blocker = ctx.skillReading?.blocker();
  if (blocker) throw new AgentToolError('skill_not_read', blocker);
  const design = await turnDesign(ctx);
  if (ctx.design!.claimWrite?.() === false) throw new AgentToolError('write_limit', 'this job has made all the writes it may; answer now without calling tools');
  const author: DesignAuthor = { createdBy: ctx.requestedBy, origin: 'agent', summary: ctx.design!.request };
  try {
    return await work({ store: createDesignStore(ctx.pool, ctx.orgId), designId: design.id, author });
  } catch (error: unknown) {
    if (error instanceof ElementLockedError) {
      ctx.onLocked?.(error.elements);
      throw new AgentToolError(error.code, `${error.message}. Only a person can unlock it: do not try again. Do the rest and say what you left as it was.`);
    }
    if (error instanceof DesignStoreError) throw new AgentToolError(error.code, error.message);
    throw error;
  }
}

interface ToolSpec<TSchema extends z.ZodType> {
  name: string;
  description: string;
  inputSchema: TSchema;
  execute(ctx: AgentToolContext, input: z.output<TSchema>): Promise<unknown>;
}

function designTool<TSchema extends z.ZodType>(spec: ToolSpec<TSchema>, declaration: { writes: boolean; maxOutputBytes?: number }): AgentTool {
  return {
    ...spec,
    writes: declaration.writes,
    permission: declaration.writes ? 'edit_document' : 'view',
    maxOutputBytes: declaration.maxOutputBytes ?? TOOL_OUTPUT_MAX_BYTES,
    terminal: false,
    execute: (ctx, input) => spec.execute(ctx, input as z.output<TSchema>),
  };
}

const listTool = designTool(
  {
    name: 'list_design_files',
    description: 'Lists the files of the design: path, version and size. Also the attached images, if any: use one as <img src="assets/name"> (you cannot see them).',
    inputSchema: z.object({}),
    async execute(ctx) {
      const design = await turnDesign(ctx);
      const repos = createTenantDb(ctx.pool).forOrg(ctx.orgId);
      // Attached images, by name and size only: the model cannot see them.
      // Only to the one who attached them: whoever else asks cannot put them in a screen either.
      const owner = design.conversationId ? (await repos.agent.conversations.findById(design.conversationId))?.ownerId : undefined;
      const images = (owner === ctx.requestedBy ? await listDesignImages(repos, design) : []).map(({ path, width, height }) => ({ path, width, height }));
      return { kind: design.kind, title: design.title, files: await repos.designs.listFiles(design.id), ...(images.length > 0 ? { images } : {}) };
    },
  },
  { writes: false },
);

const readTool = designTool(
  {
    name: 'read_design_file',
    description: `Reads a design file, at most ${DESIGN_READ_MAX_CHARS} characters at a time; continue from "nextOffset".`,
    inputSchema: z.object({ path: pathSchema, offset: z.number().int().nonnegative().default(0), limit: z.number().int().positive().max(DESIGN_READ_MAX_CHARS).default(DESIGN_READ_MAX_CHARS) }),
    async execute(ctx, { path, offset, limit }) {
      const design = await turnDesign(ctx);
      const file = await createTenantDb(ctx.pool).forOrg(ctx.orgId).designs.readFile(design.id, path);
      if (!file) throw new AgentToolError('file_not_found', `no file at ${path}`);
      const end = offset + limit;
      return { path, version: file.version, totalChars: file.content.length, offset, content: file.content.slice(offset, end), ...(end < file.content.length ? { nextOffset: end } : {}) };
    },
  },
  { writes: false, maxOutputBytes: DESIGN_READ_MAX_BYTES },
);

const written = ({ file, revision }: { file: { path: string; version: number; bytes: number }; revision: number }) => ({ ...file, revision });

const createTool = designTool(
  {
    name: 'create_design_file',
    description: `Creates a new file of the design (html, css, svg, md, json or txt; no scripts), with at most ${DESIGN_WRITE_MAX_CHARS} characters. For a long screen create its skeleton and add the rest with append_design_file or patch_design_file.`,
    inputSchema: z.object({ path: pathSchema, content: contentSchema }),
    execute: async (ctx, { path, content }) => {
      assertIsContent(content);
      return change(ctx, async ({ store, designId, author }) => written(await store.writeFile(designId, { path, content, expectedVersion: null }, author)));
    },
  },
  { writes: true },
);

const appendTool = designTool(
  {
    name: 'append_design_file',
    description: 'Adds text at the end of a design file.',
    inputSchema: z.object({ path: pathSchema, content: contentSchema.min(1), expectedVersion: versionSchema.optional() }),
    execute: async (ctx, input) => {
      assertIsContent(input.content);
      return change(ctx, async ({ store, designId, author }) => written(await store.appendFile(designId, input, author)));
    },
  },
  { writes: true },
);

const patchTool = designTool(
  {
    name: 'patch_design_file',
    description: 'Replaces one exact piece of text of a design file; read it first and quote it exactly. Say which "occurrence" (from 0) when it appears more than once. Prefer this to rewriting a file. Al guardar un .html se le agregan atributos data-cn-id: leé el archivo antes de citar texto de él.',
    inputSchema: z.object({ path: pathSchema, expectedText: z.string().min(1).max(DESIGN_WRITE_MAX_CHARS), replacement: contentSchema, occurrence: z.number().int().nonnegative().optional(), expectedVersion: versionSchema.optional() }),
    execute: async (ctx, input) => {
      assertIsContent(input.replacement);
      return change(ctx, async ({ store, designId, author }) => written(await store.patchFile(designId, input, author)));
    },
  },
  { writes: true },
);

const deleteTool = designTool(
  {
    name: 'delete_design_file',
    description: 'Deletes a file of the design.',
    inputSchema: z.object({ path: pathSchema, expectedVersion: versionSchema.optional() }),
    execute: (ctx, input) => change(ctx, async ({ store, designId, author }) => ({ deleted: input.path, ...(await store.deleteFile(designId, input, author)) })),
  },
  { writes: true },
);

export const DESIGN_FILE_TOOLS: readonly AgentTool[] = [listTool, readTool, createTool, appendTool, patchTool, deleteTool];
/** What a conversation reads of a design; it changes a screen only with `edit_design_source` (WO-955). */
export const DESIGN_SOURCE_READ_TOOLS: readonly AgentTool[] = [listTool, readTool];

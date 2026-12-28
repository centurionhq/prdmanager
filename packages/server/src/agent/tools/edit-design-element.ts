/**
 * `edit_design_element` (SDD-161 D2/D3, WO-1148): operations over the element the person selected, applied at
 * once as one revision, without a card. The model names no design, screen or element, writes at most once in
 * a turn, and never over a version it has not read.
 */
import { designPatchSchema, type DesignPatchOperation } from '@prdm/contracts';
import { z } from 'zod';
import { designEditEvent, EDIT_DESIGN_ELEMENT_TOOL } from '../construir/design-events.js';
import { lintDesign, type DesignLintFinding } from '../../design/lint.js';
import { SourcePatchError } from '../../design/source-patches.js';
import { createDesignStore, DesignStoreError } from '../../design/store.js';
import { AgentToolError, TOOL_OUTPUT_MAX_BYTES, type AgentToolContext } from './context.js';
import { assertNoActiveJob } from './design-tokens.js';
import { turnElementFile } from './read-design-element.js';
import type { AgentTool } from './tool.js';

const MAX_OPERATIONS = 10;
const MAX_CONFLICTS = 2;

/** Every operation of the editor but `move`, which names a second element, and without the id. */
const operationSchema = z.discriminatedUnion(
  'kind',
  (designPatchSchema.options as readonly z.ZodObject[])
    .map((option) => option as z.ZodObject<{ kind: z.ZodLiteral<string>; id: z.ZodString }>)
    .filter((option) => option.shape.kind.value !== 'move')
    .map((option) => option.omit({ id: true })) as unknown as [z.ZodObject<{ kind: z.ZodLiteral<string> }>],
);

const inputSchema = z.strictObject({
  /** What changed, in a few words, for the person. */
  summary: z.string().min(1).max(200),
  operations: z.array(operationSchema).min(1).max(MAX_OPERATIONS),
});

const newProblems = (path: string, before: string, after: string): Pick<DesignLintFinding, 'id' | 'message' | 'fix'>[] => {
  const problems = (content: string) => lintDesign([{ path, content }]).filter((finding) => finding.severity === 'P0');
  const known = new Set(problems(before).map((finding) => finding.id));
  return problems(after)
    .filter((finding) => !known.has(finding.id))
    .map(({ id, message, fix }) => ({ id, message, fix }));
};

async function write(ctx: AgentToolContext, operations: DesignPatchOperation[]) {
  const { element, file } = await turnElementFile(ctx);
  await assertNoActiveJob(ctx, element.designId);
  const author = { createdBy: ctx.requestedBy, origin: 'agent' as const, summary: element.request };
  const written = await createDesignStore(ctx.pool, ctx.orgId).editFile(element.designId, { path: element.path, expectedVersion: element.version, operations }, author);
  element.version = written.file.version;
  const after = (await turnElementFile(ctx)).file.content;
  return { element, written, warnings: newProblems(element.path, file.content, after) };
}

/** One per turn: it remembers what the turn already did. */
export function createEditDesignElementTool(): AgentTool {
  let changed = false;
  let conflicts = 0;
  const givenUp = () => new AgentToolError('version_conflict', 'the screen keeps changing while you work: do not try again, tell the person it was not changed');

  return {
    name: EDIT_DESIGN_ELEMENT_TOOL,
    description:
      'Changes the element the person selected, at once and as one change they can undo. Read it first with read_design_element. Call it once, with every operation. It cannot touch anything outside the element; "replace-element" gives it new HTML, one element, with no scripts, handlers or outside addresses.',
    inputSchema,
    writes: true,
    permission: 'edit_document',
    maxOutputBytes: TOOL_OUTPUT_MAX_BYTES,
    terminal: false,
    async execute(ctx, input) {
      if (changed) throw new AgentToolError('already_changed', 'the element was already changed in this turn');
      if (conflicts >= MAX_CONFLICTS) throw givenUp();
      const { summary, operations } = input as z.output<typeof inputSchema>;
      const id = ctx.element?.elementId;
      try {
        const { element, written, warnings } = await write(ctx, operations.map((operation) => ({ ...operation, id }) as DesignPatchOperation));
        changed = true;
        element.outcome = 'written';
        const result = {
          designId: element.designId,
          path: element.path,
          elementId: element.elementId,
          revision: written.revision,
          version: written.file.version,
          summary,
          changes: [...new Set(operations.map((operation) => operation.kind))],
          ...(warnings.length > 0 ? { warnings } : {}),
        };
        const event = designEditEvent(result);
        if (event) ctx.emit?.(event);
        return result;
      } catch (error: unknown) {
        if (ctx.element) ctx.element.outcome = 'refused';
        if (error instanceof SourcePatchError) throw new AgentToolError(error.code, error.message);
        if (!(error instanceof DesignStoreError)) throw error;
        if (error.code !== 'version_conflict') throw new AgentToolError(error.code, error.message);
        conflicts += 1;
        if (conflicts >= MAX_CONFLICTS) throw givenUp();
        throw new AgentToolError('version_conflict', 'the person changed the screen meanwhile: read it again with read_design_element and try once more');
      }
    },
  };
}

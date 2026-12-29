/**
 * The agent's tools over a deck (SDD-154 F5-23): move, duplicate and delete its slides by number, as one
 * change the person can undo, and open the presentation. They reach only the deck of the turn, never one named
 * by the model, and go through the same closed operations as the buttons on the canvas.
 */
import type { ConstruirDesignEdit, DeckOperation, DesignCommentAnchor } from '@prdm/contracts';
import { createTenantDb } from '@prdm/db';
import { z } from 'zod';
import { createAnchorReader, type AnchorSnapshot } from '../../design/comment-anchors.js';
import { readDeck } from '../../design/deck.js';
import { DesignTooComplexError } from '../../design/parse.js';
import { SourcePatchError } from '../../design/source-patches.js';
import { createDesignStore, DesignStoreError, ElementLockedError } from '../../design/store.js';
import { EDIT_SLIDES_TOOL, slideEditFrom } from '../construir/design-events.js';
import { AgentToolError, TOOL_OUTPUT_MAX_BYTES, type AgentToolContext } from './context.js';
import { assertNoActiveJob } from './design-tokens.js';
import type { AgentTool } from './tool.js';

export const PRESENT_DECK_TOOL = 'present_deck';

/** One request of a person is a handful of changes at most. */
const MAX_CHANGES = 5;

const inputSchema = z.strictObject({
  action: z.enum(['list', 'move', 'duplicate', 'delete']),
  /** The slide, by its number from 1. */
  slide: z.number().int().positive().optional(),
  /** For `move`: the number it ends up with. */
  to: z.number().int().positive().optional(),
});
type Input = z.output<typeof inputSchema>;

/** The deck as it is now, if it is still this project's. */
async function read(ctx: AgentToolContext, designId: string) {
  const designs = createTenantDb(ctx.pool).forOrg(ctx.orgId).designs;
  const design = await designs.findById(designId);
  const file = design && design.projectId === ctx.project.id && design.kind === 'deck' ? await designs.readFile(designId, 'index.html') : null;
  if (!design || !file) throw new AgentToolError('no_deck', 'there is no deck to work on in this turn');
  try {
    return { design, content: file.content, slides: readDeck(file.content) };
  } catch (error: unknown) {
    if (error instanceof DesignTooComplexError) throw new AgentToolError('screen_too_complex', error.message);
    throw error;
  }
}

/** The comments that had a place in the deck before the change and have none after it. */
async function lostComments(ctx: AgentToolContext, designId: string, before: string, after: string): Promise<number> {
  const rows = await createTenantDb(ctx.pool).forOrg(ctx.orgId).designComments.list(designId);
  const [was, is] = [createAnchorReader(before), createAnchorReader(after)];
  return rows.filter((row) => {
    if (row.path !== 'index.html') return false;
    const [anchor, snapshot] = [row.anchor as DesignCommentAnchor, row.snapshot as AnchorSnapshot];
    return was.state(anchor, snapshot) !== 'lost' && is.state(anchor, snapshot) === 'lost';
  }).length;
}

async function change(ctx: AgentToolContext, designId: string, { action, slide, to }: Input) {
  const { design, content, slides } = await read(ctx, designId);
  const listed = slides.map(({ title }, index) => ({ number: index + 1, title }));
  if (action === 'list') return { slides: listed };
  const target = slide === undefined ? undefined : slides[slide - 1];
  if (!target) throw new AgentToolError('unknown_slide', `say which slide, by its number from 1 to ${slides.length}`);
  if (action === 'move' && to === undefined) throw new AgentToolError('invalid_arguments', 'move needs "to": the number the slide ends up with');
  const operation: DeckOperation = action === 'move' ? { kind: 'move', slideId: target.id, to: to! } : { kind: action, slideId: target.id };
  await assertNoActiveJob(ctx, designId);
  const author = { createdBy: ctx.requestedBy, origin: 'agent' as const, summary: `slide ${action}` };
  // Against the revision that was read: a change made in between is not written over.
  const written = await createDesignStore(ctx.pool, ctx.orgId).editSlides(designId, { expectedRevision: design.revision, operation }, author);
  const after = (await read(ctx, designId)).content;
  return {
    designId,
    revision: written.revision,
    changed: written.revision !== design.revision,
    action,
    slide: { number: written.slide.number, title: written.slide.title.slice(0, 200) },
    lostComments: await lostComments(ctx, designId, content, after),
  };
}

export function createDeckTools(designId: string): readonly AgentTool[] {
  let changes = 0;
  const slidesTool: AgentTool = {
    name: EDIT_SLIDES_TOOL,
    description:
      'The slides of the deck: "list" says them with their numbers; "move" (slide, to), "duplicate" (slide) and "delete" (slide) change them at once, as one change the person can undo. Slide numbers change after each of those. Comments of a deleted slide are kept as lost.',
    inputSchema,
    writes: true,
    permission: 'edit_document',
    maxOutputBytes: TOOL_OUTPUT_MAX_BYTES,
    terminal: false,
    async execute(ctx, input) {
      const asked = input as Input;
      if (asked.action !== 'list' && changes >= MAX_CHANGES) throw new AgentToolError('too_many_changes', `at most ${MAX_CHANGES} changes to the slides in one turn`);
      try {
        const result = await change(ctx, designId, asked);
        if (asked.action !== 'list') changes += 1;
        const edit: ConstruirDesignEdit | null = slideEditFrom(result);
        if (edit) ctx.emit?.({ type: 'design_edit', edit });
        return result;
      } catch (error: unknown) {
        if (error instanceof SourcePatchError) throw new AgentToolError(error.code, error.message);
        if (error instanceof ElementLockedError) throw new AgentToolError(error.code, `${error.message}. Only a person can unlock it: do not try again.`);
        if (error instanceof DesignStoreError) throw new AgentToolError(error.code, error.message);
        throw error;
      }
    },
  };
  const presentTool: AgentTool = {
    name: PRESENT_DECK_TOOL,
    description: "Opens the speaker's view of the deck beside the chat, with the notes and a button for the projection window. It changes nothing.",
    inputSchema: z.strictObject({}),
    writes: false,
    permission: 'view',
    maxOutputBytes: TOOL_OUTPUT_MAX_BYTES,
    terminal: false,
    async execute(ctx) {
      const { slides } = await read(ctx, designId);
      ctx.emit?.({ type: 'design_present', designId });
      return { presenting: true, slides: slides.length };
    },
  };
  return [slidesTool, presentTool];
}

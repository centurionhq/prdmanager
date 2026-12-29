/**
 * The comments on the designs of the conversation, from the chat (PRD-046 R11.2, R14.2; WO-960): one tool
 * reads them and one leaves the card that sends the open ones. What a comment says is a person's text, so it
 * reaches the model as data, like every tool result, and nothing is sent without the person's click.
 */
import { randomUUID } from 'node:crypto';
import { DESIGN_COMMENTS_SEND_MAX, type DesignCommentAnchor } from '@prdm/contracts';
import { createTenantDb, type DesignCommentWithAuthor, type DesignRecord } from '@prdm/db';
import { z } from 'zod';
import { createAnchorReader, type AnchorReader, type AnchorSnapshot } from '../../design/comment-anchors.js';
import { allUnderLock } from '../../design/send-comments.js';
import { openCard } from '../construir/open-card.js';
import { AgentToolError, TOOL_OUTPUT_MAX_BYTES, type AgentToolContext } from './context.js';
import { withoutBlankOptionals, type AgentTool } from './tool.js';

const LISTED_MAX = 50;
const BODY_MAX = 300;

interface Numbered {
  readonly design: DesignRecord;
  readonly comment: DesignCommentWithAuthor;
  readonly number: number;
}

const designsOf = (ctx: AgentToolContext) => createTenantDb(ctx.pool).forOrg(ctx.orgId);

/** Numbered as the panel numbers them: across the conversation's designs, in the order they were written. */
async function commentsOf(ctx: AgentToolContext): Promise<Numbered[]> {
  const repos = designsOf(ctx);
  const designs = await repos.designs.list({ projectId: ctx.project.id, conversationId: ctx.conversationId });
  const all = await Promise.all(designs.map(async (design) => (await repos.designComments.list(design.id)).map((comment) => ({ design, comment }))));
  return all
    .flat()
    .sort((a, b) => a.comment.createdAt.getTime() - b.comment.createdAt.getTime() || a.comment.id.localeCompare(b.comment.id))
    .map((entry, index) => ({ ...entry, number: index + 1 }));
}

async function describe(ctx: AgentToolContext, entries: readonly Numbered[]) {
  const { designs } = designsOf(ctx);
  const readers = new Map<string, AnchorReader>();
  const described = [];
  for (const { design, comment, number } of entries) {
    const key = `${design.id}:${comment.path}`;
    let reader = readers.get(key);
    if (!reader) readers.set(key, (reader = createAnchorReader((await designs.readFile(design.id, comment.path))?.content ?? null)));
    described.push({
      number,
      designId: design.id,
      design: design.title,
      screen: comment.path,
      author: comment.authorName,
      status: comment.status,
      anchorState: reader.state(comment.anchor as DesignCommentAnchor, comment.snapshot as AnchorSnapshot),
      comment: comment.body.slice(0, BODY_MAX),
    });
  }
  return described;
}

const listTool: AgentTool = {
  name: 'list_design_comments',
  writes: false,
  permission: 'view',
  maxOutputBytes: TOOL_OUTPUT_MAX_BYTES,
  terminal: false,
  description: 'Lists the comments people left on the designs of this conversation: number, screen, author, status and whether what each is about is still there.',
  inputSchema: z.strictObject({}),
  async execute(ctx) {
    const all = await commentsOf(ctx);
    return { open: all.filter(({ comment }) => comment.status === 'open').length, total: all.length, comments: await describe(ctx, all.slice(-LISTED_MAX)) };
  },
};

const proposeSchema = withoutBlankOptionals(z.strictObject({ designId: z.uuid().optional() }));

const proposeTool: AgentTool = {
  name: 'propose_send_comments',
  writes: false,
  permission: 'view',
  maxOutputBytes: TOOL_OUTPUT_MAX_BYTES,
  terminal: true,
  description: 'Proposes, with a card the person confirms, sending the open comments of one design to the designer to be resolved, and ends your turn.',
  inputSchema: proposeSchema,
  async execute(ctx, input) {
    const { designId } = input as z.output<typeof proposeSchema>;
    const open = (await commentsOf(ctx)).filter(({ comment }) => comment.status === 'open');
    const designs = [...new Map(open.map(({ design }) => [design.id, design])).values()];
    if (designs.length === 0) throw new AgentToolError('no_open_comments', 'there are no open comments to send');
    const design = designId === undefined ? (designs.length === 1 ? designs[0] : undefined) : designs.find((candidate) => candidate.id === designId);
    if (!design) throw new AgentToolError('unknown_design', `say which design, in designId: ${designs.map((candidate) => candidate.id).join(', ')}`);
    const comments = open.filter((entry) => entry.design.id === design.id).slice(0, DESIGN_COMMENTS_SEND_MAX).map(({ comment }) => comment);
    if (await allUnderLock(designsOf(ctx).designs, design.id, comments)) throw new AgentToolError('element_locked', 'those comments are on locked elements; the person has to unlock them first');
    await openCard(ctx, { id: randomUUID(), kind: 'confirm', action: 'send_comments', title: design.title, designId: design.id, commentIds: comments.map(({ id }) => id) });
    return { proposed: comments.length, title: design.title, status: 'waiting for the person to confirm' };
  },
};

export const DESIGN_COMMENT_TOOLS: readonly AgentTool[] = [listTool, proposeTool];

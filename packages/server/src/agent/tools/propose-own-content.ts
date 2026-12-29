/**
 * `propose_own_content` (SDD-154, PRD-046 R15.5 and R13.4): the person asks in the conversation to add a skill
 * or template of their own, to keep a design as a template, or to review what waits. It only leaves a card.
 */
import { randomUUID } from 'node:crypto';
import { can, designKindSchema, userContentTypeSchema, type ReviewContentCard, type SaveContentCard } from '@prdm/contracts';
import { createTenantDb, type OrgRepositories } from '@prdm/db';
import { z } from 'zod';
import { checkedFiles } from '../../catalog/user-content.js';
import { HttpError } from '../../errors.js';
import { openCard } from '../construir/open-card.js';
import { AgentToolError, TOOL_OUTPUT_MAX_BYTES, type AgentToolContext } from './context.js';
import type { AgentTool } from './tool.js';

const inputSchema = z.object({
  operation: z.enum(['add', 'from_design', 'review']),
  type: userContentTypeSchema.optional(),
  name: z.string().max(100).optional(),
  when: z.string().max(300).optional(),
  kinds: z.array(designKindSchema).max(9).optional(),
  attachmentIds: z.array(z.string().max(100)).max(20).optional(),
  designId: z.string().max(100).optional(),
});
type Input = z.infer<typeof inputSchema>;

const oneLine = (text: string | undefined) => (text ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').trim();

function named(input: Input): string {
  const name = oneLine(input.name);
  if (!name) throw new AgentToolError('missing_name', 'give it a name');
  return name;
}

async function addCard(ctx: AgentToolContext, repos: OrgRepositories, input: Input): Promise<SaveContentCard> {
  const name = named(input);
  const when = oneLine(input.when);
  const ids = input.attachmentIds ?? [];
  if (!input.type || !when || ids.length === 0) throw new AgentToolError('incomplete', 'type, when to use it and the attachmentIds of its files are needed; read_attachment lists them');
  const files: { path: string; content: string }[] = [];
  for (const id of ids) {
    const file = z.uuid().safeParse(id).success ? await repos.attachments.read(id) : null;
    if (!file || file.conversationId !== ctx.conversationId) throw new AgentToolError('attachment_not_found', 'there is no such file in this conversation');
    // An image or an unread file has no text: an empty name-only entry is refused as binary.
    files.push({ path: file.name, content: file.extractedText ?? '\u0000' });
  }
  const kinds = input.kinds?.length ? input.kinds : (['web_prototype'] as const).slice();
  try {
    checkedFiles(input.type, files, kinds);
  } catch (error) {
    if (error instanceof HttpError) throw new AgentToolError('content_rejected', error.message);
    throw error;
  }
  return { id: randomUUID(), kind: 'confirm', action: 'save_user_content', title: name, contentType: input.type, when, kinds, files: files.map((file) => file.path), attachmentIds: ids };
}

async function fromDesignCard(ctx: AgentToolContext, repos: OrgRepositories, input: Input): Promise<SaveContentCard> {
  const design = input.designId && z.uuid().safeParse(input.designId).success ? await repos.designs.findById(input.designId) : null;
  if (!design || design.projectId !== ctx.project.id || design.conversationId !== ctx.conversationId) throw new AgentToolError('design_not_found', 'there is no such design in this conversation');
  const name = named(input);
  const when = oneLine(input.when) || `Una copia de «${oneLine(design.title)}»`.slice(0, 300);
  return { id: randomUUID(), kind: 'confirm', action: 'save_user_content', title: name, contentType: 'template', when, kinds: [design.kind], files: ['index.html'], attachmentIds: [], designId: design.id };
}

async function reviewCard(ctx: AgentToolContext, repos: OrgRepositories, input: Input): Promise<ReviewContentCard> {
  if (!can(await ctx.loadSubject(), 'manage_project_settings')) throw new AgentToolError('not_admin', 'only an admin of the project approves: it stays pending and is not used until then');
  const pending = (await repos.userContent.list(ctx.project.id)).filter((content) => content.status === 'pending');
  const wanted = oneLine(input.name).toLowerCase();
  const matching = wanted ? pending.filter((content) => content.name.toLowerCase().includes(wanted)) : pending;
  const [content] = matching;
  if (!content) throw new AgentToolError('nothing_pending', pending.length ? `none with that name waits; waiting: ${pending.map((item) => item.name).join(', ')}` : 'nothing waits for approval');
  if (matching.length > 1) throw new AgentToolError('several_pending', `ask which one: ${matching.map((item) => item.name).join(', ')}`);
  return { id: randomUUID(), kind: 'confirm', action: 'review_user_content', title: content.name, contentId: content.id, contentType: content.type, version: content.version };
}

export const proposeOwnContentTool: AgentTool<Input> = {
  name: 'propose_own_content',
  writes: false,
  permission: 'edit_document',
  maxOutputBytes: TOOL_OUTPUT_MAX_BYTES,
  terminal: true,
  description:
    'Proposes with a card, and ends your turn: operation "add" saves attached text files as a skill (SKILL.md and its notes) or a template (index.html) of this project (type, name, when, attachmentIds); "from_design" keeps a copy of a design of this conversation as a template (designId, name); "review" shows an admin what waits for approval (name, if the person said one). What is added waits for an admin before anyone uses it. If refused, tell the person why.',
  inputSchema,
  async execute(ctx, input) {
    const repos = createTenantDb(ctx.pool).forOrg(ctx.orgId);
    const card = input.operation === 'add' ? await addCard(ctx, repos, input) : input.operation === 'from_design' ? await fromDesignCard(ctx, repos, input) : await reviewCard(ctx, repos, input);
    await openCard(ctx, card);
    return { proposed: input.operation, title: card.title, status: 'waiting for the person to confirm' };
  },
};

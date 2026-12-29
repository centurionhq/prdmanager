/**
 * `propose_import` (SDD-155; WO-1087): the person asks in the conversation to bring a design from outside.
 * The card says what will be read; nothing is requested from anywhere until their click. A source this server
 * does not have is refused here, with the reason, before any card.
 */
import { randomUUID } from 'node:crypto';
import { designImportRequestSchema, designImportSourceSchema, type DesignImportRequest } from '@prdm/contracts';
import { createTenantDb } from '@prdm/db';
import { z } from 'zod';
import type { Importer } from '../../import/importer.js';
import { openCard } from '../construir/open-card.js';
import { AgentToolError, TOOL_OUTPUT_MAX_BYTES, type AgentToolContext } from './context.js';
import { withoutBlankOptionals, type AgentTool } from './tool.js';

const inputSchema = withoutBlankOptionals(
  z.object({
    source: designImportSourceSchema,
    url: z.string().max(2000).optional(),
    repository: z.string().max(140).optional(),
    paths: z.array(z.string().max(300)).max(30).optional(),
    attachmentId: z.string().max(100).optional(),
    fileUrl: z.string().max(2000).optional(),
  }),
);
type Input = z.infer<typeof inputSchema>;

function requestOf(input: Input): DesignImportRequest {
  const { source, url, repository, paths, attachmentId, fileUrl } = input;
  const asked =
    source === 'url' ? { source, url } : source === 'repository' ? { source, repository, paths } : source === 'figma' ? { source, fileUrl } : { source, attachmentId };
  const request = designImportRequestSchema.safeParse(asked);
  if (!request.success) throw new AgentToolError('invalid_import', 'url and fileUrl are https addresses without credentials; a repository is "owner/name" with the paths of the files; a capture is the attachmentId of an image');
  return request.data;
}

/** The name the card shows: what the person can recognize, without control characters. */
async function titleOf(ctx: AgentToolContext, request: DesignImportRequest): Promise<string> {
  if (request.source === 'url') return request.url;
  if (request.source === 'repository') return request.repository;
  if (request.source === 'figma') return request.fileUrl;
  const attachments = createTenantDb(ctx.pool).forOrg(ctx.orgId).attachments;
  const file = z.uuid().safeParse(request.attachmentId).success ? await attachments.read(request.attachmentId) : null;
  if (!file || file.conversationId !== ctx.conversationId || !file.path) throw new AgentToolError('not_a_capture', 'that is not an image attached to this conversation; read_attachment lists them');
  return file.name;
}

export function proposeImportTool(importer: Importer, orgSlug: string): AgentTool<Input> {
  return {
    name: 'propose_import',
    writes: false,
    permission: 'edit_document',
    maxOutputBytes: TOOL_OUTPUT_MAX_BYTES,
    terminal: true,
    description:
      'Proposes, with a card the person confirms, bringing a new design from outside and ends your turn. source "url" (url), "repository" (repository and the paths of its style, token or markup files), "figma" (fileUrl) or "capture" (attachmentId of an attached image, which only becomes a layer to trace over: you cannot see it). Only an address the person wrote. If it cannot be done, the error says why: tell the person.',
    inputSchema,
    async execute(ctx, input) {
      const request = requestOf(input);
      const refused = importer.refusal(request, orgSlug);
      if (refused) throw new AgentToolError('import_unavailable', refused);
      const title = (await titleOf(ctx, request)).replace(/[\x00-\x1f\x7f]+/g, ' ').slice(0, 200);
      await openCard(ctx, { id: randomUUID(), kind: 'confirm', action: 'import_design', title, request });
      return { proposed: request.source, status: 'waiting for the person to confirm' };
    },
  };
}

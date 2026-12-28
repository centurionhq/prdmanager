/**
 * The comments a person sends to the designer (SDD-142, WO-961; PRD-046 R11.2): they travel fenced, as data,
 * and the model reports which ones it resolved. Only those are marked, and only when the job delivers; the
 * rest stay open. None is dropped on the way.
 */
import { createTenantDb } from '@prdm/db';
import type { DesignCommentAnchor } from '@prdm/contracts';
import type { Pool } from 'pg';
import { z } from 'zod';
import { fenceUntrustedContent } from '../agent/fence.js';
import { TOOL_OUTPUT_MAX_BYTES } from '../agent/tools/context.js';
import type { AgentTool } from '../agent/tools/tool.js';
import { createAnchorReader, type AnchorReader, type AnchorSnapshot } from './comment-anchors.js';

export interface SentComments {
  /** What goes in the request to the model. */
  block: string;
  tool: AgentTool;
  /** Marks what was reported as resolved and says what is left. */
  settle(resolvedBy: string): Promise<{ resolved: string[]; pending: string[] }>;
}

export async function loadSentComments(pool: Pool, orgId: string, designId: string, commentIds: readonly string[]): Promise<SentComments> {
  const repos = createTenantDb(pool).forOrg(orgId);
  const sent = (await repos.designComments.list(designId)).filter((comment) => commentIds.includes(comment.id));
  const readers = new Map<string, AnchorReader>();
  const data = [];
  for (const comment of sent) {
    let reader = readers.get(comment.path);
    if (!reader) readers.set(comment.path, (reader = createAnchorReader((await repos.designs.readFile(designId, comment.path))?.content ?? null)));
    const anchor = comment.anchor as DesignCommentAnchor;
    data.push({ id: comment.id, screen: comment.path, anchor, anchorState: reader.state(anchor, comment.snapshot as AnchorSnapshot), comment: comment.body });
  }

  const reported = new Set<string>();
  const inputSchema = z.object({ commentIds: z.array(z.string().max(64)).max(100) });
  const tool: AgentTool<z.infer<typeof inputSchema>> = {
    name: 'report_resolved_comments',
    description: 'Says which of the comments sent with this request your changes resolved. Report only those you did resolve.',
    inputSchema,
    writes: false,
    permission: 'edit_document',
    maxOutputBytes: TOOL_OUTPUT_MAX_BYTES,
    terminal: false,
    async execute(_ctx, { commentIds: ids }) {
      const known = new Set(sent.map((comment) => comment.id));
      for (const id of ids) if (known.has(id)) reported.add(id);
      return { recorded: ids.filter((id) => known.has(id)), unknown: ids.filter((id) => !known.has(id)) };
    },
  };

  return {
    block: `Resolve these comments on the design, then call report_resolved_comments with the ids of those you resolved.\n${fenceUntrustedContent('design_comments', JSON.stringify(data))}`,
    tool,
    async settle(resolvedBy) {
      const resolved = sent.filter((comment) => reported.has(comment.id)).map((comment) => comment.id);
      for (const id of resolved) await repos.designComments.setStatus(designId, id, 'resolved', resolvedBy);
      return { resolved, pending: sent.filter((comment) => !reported.has(comment.id)).map((comment) => comment.id) };
    },
  };
}

/**
 * `read_document` (SDD-009 §Herramientas): "copia de trabajo con números de línea" — the *live* Yjs
 * working copy (never the last-published snapshot), so the agent always reasons about exactly what a
 * concurrent human editor currently sees, numbered so `propose_edit` (WO-173) and a human reviewer can
 * both refer to "line 12" unambiguously.
 *
 * WO-974: a body that does not fit is answered with the index of its sections and the first page; the
 * model then asks for the sections or pages it needs.
 */
import { z } from 'zod';
import { can } from '@prdm/contracts';
import { projectDoc } from '@prdm/collab';
import { reconstructLiveYDoc } from '../../collab/reconstruct-ydoc.js';
import { AgentToolPermissionError, requireDocument, type AgentToolContext } from './context.js';
import { documentView, PAGE_MAX_BYTES } from './sections.js';
import { READ_ONLY_DECLARATION, type AgentTool } from './tool.js';

const inputSchema = z.object({
  sections: z.array(z.number().int().positive()).min(1).max(20).optional(),
  page: z.number().int().positive().optional(),
});

export const readDocumentTool: AgentTool<z.infer<typeof inputSchema>> = {
  name: 'read_document',
  ...READ_ONLY_DECLARATION,
  description: `Reads the document's current working copy (frontmatter fields and body), with 1-indexed line numbers on every body line. A body over ${PAGE_MAX_BYTES / 1024} KB comes with an index of its sections and in pages: pass sections (numbers from that index) and/or page.`,
  inputSchema,
  async execute(ctx: AgentToolContext, input) {
    const subject = await ctx.loadSubject();
    if (!can(subject, 'view')) throw new AgentToolPermissionError();
    const document = requireDocument(ctx);

    const { ydoc } = await reconstructLiveYDoc(ctx.pool, ctx.orgId, document.id);
    const projection = projectDoc(ydoc);
    return documentView(projection.fields, projection.body.split('\n'), input);
  },
};

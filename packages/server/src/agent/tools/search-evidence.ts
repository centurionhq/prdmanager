/** `search_evidence` (SDD-140): the feedback and artifacts that can support a BC. Never invents: it only finds. */
import { z } from 'zod';
import { scanProject } from '../construir/initiatives.js';
import { READ_ONLY_DECLARATION, type AgentTool } from './tool.js';

const MAX_RESULTS = 10;
const EXCERPT_LENGTH = 300;

const inputSchema = z.object({ query: z.string().max(200).optional() });

export const searchEvidenceTool: AgentTool<z.infer<typeof inputSchema>> = {
  name: 'search_evidence',
  ...READ_ONLY_DECLARATION,
  description: 'Searches the project’s feedback (FB) and artifacts (ART) by words. Returns the matches that exist; if there are none, there is no evidence.',
  inputSchema,
  async execute(ctx, input) {
    const words = (input.query ?? '').toLowerCase().split(/\s+/).filter((word) => word.length > 2);
    const scored = (await scanProject(ctx))
      .filter((doc) => doc.frontmatter.type === 'FB' || doc.frontmatter.type === 'ART')
      .map((doc) => {
        const text = `${doc.node.id} ${doc.node.title} ${doc.node.body}`.toLowerCase();
        return { doc, score: words.filter((word) => text.includes(word)).length };
      })
      .filter(({ score }) => words.length === 0 || score > 0)
      .sort((a, b) => b.score - a.score || b.doc.node.id.localeCompare(a.doc.node.id));
    return {
      total: scored.length,
      evidence: scored.slice(0, MAX_RESULTS).map(({ doc }) => ({ id: doc.node.id, title: doc.node.title, status: doc.node.status, excerpt: doc.node.body.trim().slice(0, EXCERPT_LENGTH) })),
    };
  },
};

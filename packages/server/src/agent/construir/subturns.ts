/**
 * The sub-turns the server launches inside a Construir turn (SDD-158, ADR-012 D12: the model cannot call
 * them): the reviewer of what was just written and the research behind a new draft. What they find reaches
 * the model as fenced data and is never saved with the transcript.
 */
import { fenceUntrustedContent } from '../fence.js';
import type { LlmMessage } from '../llm-client.js';
import { runResearch } from '../research/run-research.js';
import { reviewDocument } from '../review-document.js';
import type { SubTurn } from '../run-turn.js';
import type { AgentToolContext } from '../tools/context.js';
import { scanProject } from './initiatives.js';
import { renderCurrentDocument } from './requirements.js';

const REVIEW_NOTE = 'Revisión automática del servidor, no la escribió la persona: otro lector marcó esto en lo que hay escrito. Corregí lo que corresponda sin inventar datos, o decí qué queda pendiente.';
const EVIDENCE_NOTE = 'Investigación automática del servidor, no la escribió la persona: esto es lo que hay en el proyecto, con su fuente. Lo que no tiene fuente es una pregunta abierta, no un hecho.';

/** Conversations whose research is kept. One server instance (ADR-006); a restart forgets them. */
const MAX_REMEMBERED = 200;
const remembered = new Map<string, LlmMessage>();

const note = (text: string, label: string, data: unknown): LlmMessage => ({ role: 'user', content: `${text}\n${fenceUntrustedContent(label, JSON.stringify(data))}` });

function remember(conversationId: string, message: LlmMessage): void {
  remembered.set(conversationId, message);
  const oldest = remembered.keys().next().value;
  if (remembered.size > MAX_REMEMBERED && oldest !== undefined) remembered.delete(oldest);
}

export async function reviewNote({ llmClient, signal }: SubTurn, toolCtx: AgentToolContext, docId: string): Promise<LlmMessage | null> {
  const { renderedMarkdown } = await renderCurrentDocument(toolCtx, docId);
  const { findings } = await reviewDocument({ llmClient, document: renderedMarkdown, enabled: true, signal });
  return findings.length > 0 ? note(REVIEW_NOTE, 'review', findings) : null;
}

/** Researches when asked to and there is evidence to read; otherwise repeats what this conversation found. */
export async function evidenceNote({ llmClient, signal }: SubTurn, toolCtx: AgentToolContext, question: string | undefined): Promise<LlmMessage | null> {
  if (!question) return remembered.get(toolCtx.conversationId) ?? null;
  const hasEvidence = (await scanProject(toolCtx)).some((doc) => doc.frontmatter.type === 'FB' || doc.frontmatter.type === 'ART');
  if (!hasEvidence) return null;
  const { status, records, openQuestions } = await runResearch({ llmClient, toolCtx, question, reasoningEffort: 'low', signal });
  if (status !== 'done') return null;
  const found = note(EVIDENCE_NOTE, 'evidence', { records, openQuestions });
  remember(toolCtx.conversationId, found);
  return found;
}

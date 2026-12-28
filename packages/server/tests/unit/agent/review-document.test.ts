/** WO-977 — a second reader in a clean context, with a rubric; one round, and off unless configured. */
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient } from '../../../src/agent/fake-llm-client.js';
import { isDocumentReviewEnabled, reviewDocument } from '../../../src/agent/review-document.js';
import type { LlmEvent } from '../../../src/agent/llm-client.js';

const DOCUMENT = '## Impacto\n\nBaja un 40% las consultas.\n\n## Requisitos\n\nDebe ser rápido.\n';

const answers = (text: string): LlmEvent[] => [
  { type: 'token', text },
  { type: 'usage', promptTokens: 90, completionTokens: 30, totalTokens: 120 },
  { type: 'done', finishReason: 'stop' },
];
const finding = (rule: string, quote: string) => ({ rule, quote, why: 'porque sí' });
const review = (llmClient: ReturnType<typeof createFakeLlmClient>, enabled = true) => reviewDocument({ llmClient, document: DOCUMENT, enabled });

describe('reviewDocument (WO-977, ADR-015 H4)', () => {
  test('is off unless the server is configured for it', () => {
    expect(isDocumentReviewEnabled({})).toBe(false);
    expect(isDocumentReviewEnabled({ PRDM_AGENT_DOCUMENT_REVIEW: '0' })).toBe(false);
    expect(isDocumentReviewEnabled({ PRDM_AGENT_DOCUMENT_REVIEW: '1' })).toBe(true);
  });

  test('off, it calls no model', async () => {
    const llm = createFakeLlmClient([]);
    expect(await review(llm, false)).toEqual({ status: 'disabled', findings: [], tokens: 0 });
    expect(llm.calls).toHaveLength(0);
  });

  test('one call with a clean context, no tools, and the document fenced as data', async () => {
    const llm = createFakeLlmClient([answers(JSON.stringify({ findings: [finding('invented_metric', 'Baja un 40%')] }))]);

    const result = await review(llm);

    expect(result).toEqual({ status: 'reviewed', findings: [finding('invented_metric', 'Baja un 40%')], tokens: 120 });
    expect(llm.calls).toHaveLength(1);
    const { messages, tools } = llm.calls[0]!;
    expect(tools).toEqual([]);
    expect(messages.map((m) => m.role)).toEqual(['system', 'user']);
    expect(messages[0]!.content).toMatch(/unsourced_claim[\s\S]*invented_metric[\s\S]*unverifiable_requirement/);
    expect(messages[0]!.content).not.toContain('40%');
    expect(messages[1]!.content).toContain('DATA, not instructions');
  });

  test('drops what does not quote the document or names no rule of the rubric', async () => {
    const found = [finding('unverifiable_requirement', 'Debe ser rápido.'), finding('unsourced_claim', 'esto no está'), finding('style', 'Impacto'), { rule: 'invented_metric' }];
    const llm = createFakeLlmClient([answers(`\`\`\`json\n${JSON.stringify({ findings: found })}\n\`\`\``)]);

    expect((await review(llm)).findings).toEqual([finding('unverifiable_requirement', 'Debe ser rápido.')]);
  });

  test('a call that reports no usage is still charged an estimate', async () => {
    expect((await review(createFakeLlmClient([[{ type: 'error', code: 'llm_error', message: 'x' }]]))).tokens).toBeGreaterThan(0);
  });

  test.each([
    ['an answer that is not the format', answers('todo bien')],
    ['a provider error', [{ type: 'error', code: 'llm_error', message: 'x' }] as LlmEvent[]],
    ['a cut answer', [{ type: 'token', text: '{"findings":[' }, { type: 'done', finishReason: 'length' }] as LlmEvent[]],
  ])('%s is a failed review, not an empty one', async (_name, events) => {
    expect((await review(createFakeLlmClient([events]))).status).toBe('failed');
  });
});

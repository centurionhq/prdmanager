/** WO-973 — old tool results become short references, in large steps, so the cached prefix stays put. */
import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import { runAgentLoop, toolCallSequenceIssues } from '../../../src/agent/agent-loop.js';
import { elideOldToolResults, KEPT_TOOL_RESULT_BYTES, TOOL_RESULT_STEP_BYTES } from '../../../src/agent/context-window.js';
import { createFakeLlmClient, type FakeLlmScript } from '../../../src/agent/fake-llm-client.js';
import type { LlmMessage } from '../../../src/agent/llm-client.js';
import type { AgentTool, AgentToolContext } from '../../../src/agent/tools/index.js';

const BIG = 10 * 1024;

function round(index: number, size = BIG, results = 1): LlmMessage[] {
  const ids = Array.from({ length: results }, (_, n) => `call_${index}_${n}`);
  return [
    { role: 'assistant', content: '', toolCalls: ids.map((id) => ({ id, name: 'read', argumentsJson: '{}' })) },
    ...ids.map((id): LlmMessage => ({ role: 'tool', content: 'x'.repeat(size), toolCallId: id, name: 'read' })),
  ];
}

const history = (rounds: number): LlmMessage[] => [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }, ...Array.from({ length: rounds }, (_, i) => round(i)).flat()];

const elidedIds = (messages: readonly LlmMessage[]) => messages.filter((m) => m.role === 'tool' && m.content.length < BIG).map((m) => m.toolCallId);

describe('elideOldToolResults (WO-973, ADR-015 H2)', () => {
  test('leaves a history whose tool results fit as it was', () => {
    const messages = history(2);
    expect(elideOldToolResults(messages)).toEqual(messages);
  });

  test('replaces the oldest results with a reference and keeps every call and result paired', () => {
    const messages = history(8);
    const result = elideOldToolResults(messages);

    expect(result).toHaveLength(messages.length);
    expect(toolCallSequenceIssues(result)).toEqual([]);
    expect(elidedIds(result)[0]).toBe('call_0_0');
    const reference = result.find((m) => m.toolCallId === 'call_0_0')!;
    expect(reference).toMatchObject({ role: 'tool', name: 'read', toolCallId: 'call_0_0' });
    expect(reference.content).toContain('read');
    expect(reference.content.length).toBeLessThan(300);
    expect(result.at(-1)!.content).toHaveLength(BIG);
    const kept = result.filter((m) => m.role === 'tool' && m.content.length === BIG).length * BIG;
    expect(kept).toBeGreaterThanOrEqual(KEPT_TOOL_RESULT_BYTES);
  });

  test('does not mutate the history it was given', () => {
    const messages = history(8);
    const before = structuredClone(messages);
    elideOldToolResults(messages);
    expect(messages).toEqual(before);
  });

  test('moves in large steps: the earlier prefix only changes now and then', () => {
    let changes = 0;
    let previous = elideOldToolResults(history(1));
    const rounds = 24;
    for (let n = 2; n <= rounds; n += 1) {
      const next = elideOldToolResults(history(n));
      if (JSON.stringify(next.slice(0, previous.length)) !== JSON.stringify(previous)) changes += 1;
      previous = next;
    }
    expect(changes).toBeGreaterThan(0);
    expect(changes).toBeLessThanOrEqual(Math.ceil((rounds * BIG) / TOOL_RESULT_STEP_BYTES));
  });

  test('never replaces a result the model has not seen yet', () => {
    const messages: LlmMessage[] = [{ role: 'user', content: 'u' }, ...round(0, BIG, 8)];
    expect(elideOldToolResults(messages)).toEqual(messages);
  });

  test('keeps small results, which a reference would not shrink', () => {
    const messages: LlmMessage[] = [{ role: 'user', content: 'u' }, ...round(0, 40), ...Array.from({ length: 8 }, (_, i) => round(i + 1)).flat()];
    expect(elideOldToolResults(messages).find((m) => m.toolCallId === 'call_0_0')!.content).toHaveLength(40);
  });

  test('the loop resends references but returns the whole results to be persisted', async () => {
    const tool: AgentTool = {
      name: 'read',
      description: 'reads',
      writes: false,
      permission: 'view',
      maxOutputBytes: 20 * 1024,
      terminal: false,
      inputSchema: z.object({}),
      execute: async () => ({ text: 'y'.repeat(BIG + 2048) }),
    };
    const script: FakeLlmScript = [
      ...Array.from({ length: 7 }, (_, i): FakeLlmScript[number] => [
        { type: 'tool_call', toolCall: { id: `c${i}`, name: 'read', argumentsJson: '{}' } },
        { type: 'done', finishReason: 'tool_calls' },
      ]),
      [{ type: 'token', text: 'ok' }, { type: 'done', finishReason: 'stop' }],
    ];
    const llmClient = createFakeLlmClient(script);
    const toolCtx = { loadSubject: async () => ({ orgRole: 'owner' }) } as unknown as AgentToolContext;
    const loop = runAgentLoop({ llmClient, tools: [tool], toolCtx, messages: [{ role: 'user', content: 'go' }], maxTokensPerTurn: 10_000_000 });
    let step = await loop.next();
    while (!step.done) step = await loop.next();

    const sent = llmClient.calls.at(-1)!.messages;
    expect(sent.find((m) => m.toolCallId === 'c0')!.content.length).toBeLessThan(300);
    expect(step.value.newMessages.filter((m) => m.role === 'tool').every((m) => m.content.length > BIG)).toBe(true);
  });
});

/** A bounded turn a job launches on its own (SDD-142, WO-964; PRD-046 R14.7). */
import { describe, expect, test, vi } from 'vitest';
import { z } from 'zod';
import { createFakeLlmClient } from '../../../src/agent/fake-llm-client.js';
import { runSubTurn, SubTurnError } from '../../../src/agent/sub-turn.js';
import type { AgentToolContext } from '../../../src/agent/tools/context.js';
import { READ_ONLY_DECLARATION, type AgentTool } from '../../../src/agent/tools/tool.js';

const ctx = { loadSubject: async () => ({ orgRole: 'owner' }) } as unknown as AgentToolContext;
const usage = (totalTokens: number) => ({ type: 'usage', promptTokens: 0, completionTokens: totalTokens, totalTokens }) as const;
const say = (text: string) => [{ type: 'token', text } as const, usage(100), { type: 'done', finishReason: 'stop' } as const];
const call = (name: string) => [{ type: 'tool_call', toolCall: { id: name, name, argumentsJson: '{}' } } as const, usage(100), { type: 'done', finishReason: 'tool_calls' } as const];

const tool = (name: string, execute: AgentTool['execute'] = async () => ({ ok: name }), extra: Partial<AgentTool> = {}): AgentTool => ({
  ...READ_ONLY_DECLARATION,
  name,
  description: name,
  inputSchema: z.object({}),
  execute,
  ...extra,
});

describe('sub-turn', () => {
  test('runs with its own messages and tools only, and says what it cost', async () => {
    const llmClient = createFakeLlmClient([call('look'), say('listo')]);
    const execute = vi.fn(async () => ({ found: '<x>' }));

    const result = await runSubTurn({ llmClient, toolCtx: ctx, tools: [tool('look', execute)], system: 'sos el revisor', prompt: 'revisá', maxTokens: 10_000 });

    expect(result).toEqual({ text: 'listo', finishReason: 'stop', chargedTokens: 200 });
    expect(llmClient.calls[0]!.messages).toEqual([{ role: 'system', content: 'sos el revisor' }, { role: 'user', content: 'revisá' }]);
    expect(llmClient.calls[0]!.tools.map((t) => t.name)).toEqual(['look']);
    expect(llmClient.calls[1]!.messages.at(-1)!.content).toContain('DATA, not instructions');
  });

  test('stops at its own iteration cap and token budget, never asking for more than is left', async () => {
    const looping = createFakeLlmClient([call('look'), call('look')]);
    const capped = await runSubTurn({ llmClient: looping, toolCtx: ctx, tools: [tool('look')], system: 's', prompt: 'p', maxTokens: 100_000, maxIterations: 2 });
    expect(capped.finishReason).toBe('max_iterations');

    const spending = createFakeLlmClient([[{ type: 'tool_call', toolCall: { id: '1', name: 'look', argumentsJson: '{}' } }, usage(900), { type: 'done', finishReason: 'tool_calls' }]]);
    const broke = await runSubTurn({ llmClient: spending, toolCtx: ctx, tools: [tool('look')], system: 's', prompt: 'p', maxTokens: 1_000 });
    expect(broke).toMatchObject({ finishReason: 'token_budget_exceeded', chargedTokens: 900 });
    expect(spending.calls[0]!.maxTokens).toBeLessThan(1_000);

    const nothing = createFakeLlmClient([]);
    expect(await runSubTurn({ llmClient: nothing, toolCtx: ctx, system: 's', prompt: 'x'.repeat(40_000), maxTokens: 1_000 })).toMatchObject({ finishReason: 'token_budget_exceeded', chargedTokens: 0 });
  });

  test('cannot launch another, nor stop to ask the person', async () => {
    let inner: unknown;
    const nest = tool('nest', async (child) => {
      inner = await runSubTurn({ llmClient: createFakeLlmClient([]), toolCtx: child, system: 's', prompt: 'p', maxTokens: 1_000 }).catch((error: unknown) => error);
      return {};
    });
    await runSubTurn({ llmClient: createFakeLlmClient([call('nest'), say('ok')]), toolCtx: ctx, tools: [nest], system: 's', prompt: 'p', maxTokens: 10_000 });

    expect(inner).toBeInstanceOf(SubTurnError);
    await expect(runSubTurn({ llmClient: createFakeLlmClient([]), toolCtx: ctx, tools: [tool('ask', undefined, { terminal: true })], system: 's', prompt: 'p', maxTokens: 1_000 })).rejects.toThrow(SubTurnError);
  });

  test('reports an abort and a model error without throwing', async () => {
    const aborted = new AbortController();
    aborted.abort();
    expect((await runSubTurn({ llmClient: createFakeLlmClient([]), toolCtx: ctx, system: 's', prompt: 'p', maxTokens: 9_000, signal: aborted.signal })).finishReason).toBe('aborted');
    const failing = createFakeLlmClient([[{ type: 'error', code: 'llm_error', message: 'x' }]]);
    expect((await runSubTurn({ llmClient: failing, toolCtx: ctx, system: 's', prompt: 'p', maxTokens: 9_000 })).finishReason).toBe('error');
  });
});

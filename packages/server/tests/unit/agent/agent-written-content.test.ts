/** WO-932: written content is summarized in what is resent, and a turn cut by the output limit goes on. */
import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import { runAgentLoop, toolCallSequenceIssues, type AgentLoopEvent, type RunAgentLoopInput, type RunAgentLoopResult } from '../../../src/agent/agent-loop.js';
import { createFakeLlmClient, type FakeLlmScript } from '../../../src/agent/fake-llm-client.js';
import type { LlmMessage } from '../../../src/agent/llm-client.js';
import type { AgentTool, AgentToolContext } from '../../../src/agent/tools/index.js';
import { summarizeWrittenContent } from '../../../src/agent/written-content.js';

const BIG = `<p>${'a'.repeat(2000)}</p>`;
const call = (id: string, name: string, args: unknown) => ({ id, name, argumentsJson: JSON.stringify(args) });
const assistant = (...toolCalls: ReturnType<typeof call>[]): LlmMessage => ({ role: 'assistant', content: '', toolCalls });
const answer = (toolCallId: string, toolOk?: boolean) => ({ role: 'tool' as const, content: '{}', toolCallId, ...(toolOk === undefined ? {} : { toolOk }) });
const argumentsOf = (message: LlmMessage) => message.toolCalls!.map((c) => JSON.parse(c.argumentsJson) as Record<string, string>);

describe('summarizeWrittenContent (WO-932)', () => {
  test('takes written content out and says how much it was, keeping the arguments valid', () => {
    const messages = [assistant(call('1', 'create_design_file', { path: 'index.html', content: BIG })), answer('1')];

    const [first] = summarizeWrittenContent(messages);

    // Never text in an argument that takes content: a model copies what it sees itself having written.
    expect(argumentsOf(first!)[0]).toEqual({ path: 'index.html', omittedFromHistory: { content: BIG.length } });
    expect(argumentsOf(messages[0]!)[0]!.content).toBe(BIG);
  });

  test('summarizes both sides of a large patch and every append', () => {
    const [first] = summarizeWrittenContent([
      assistant(call('1', 'patch_design_file', { path: 'a.html', expectedText: BIG, replacement: 'x' }), call('2', 'append_design_file', { path: 'b.css', content: BIG })),
      answer('1'),
      answer('2'),
    ]);

    const [patch, append] = argumentsOf(first!);
    expect(patch).toEqual({ path: 'a.html', replacement: 'x', omittedFromHistory: { expectedText: BIG.length } });
    expect(append).toEqual({ path: 'b.css', omittedFromHistory: { content: BIG.length } });
  });

  test.each([
    ['failed', [assistant(call('1', 'create_design_file', { path: 'a.html', content: BIG })), answer('1', false)]],
    ['has no result yet', [assistant(call('1', 'create_design_file', { path: 'a.html', content: BIG }))]],
    ['is small', [assistant(call('1', 'create_design_file', { path: 'a.html', content: '<p>x</p>' })), answer('1')]],
    ['is another tool', [assistant(call('1', 'echo', { content: BIG })), answer('1')]],
    ['is not valid JSON', [assistant({ id: '1', name: 'create_design_file', argumentsJson: '{"content":"' }), answer('1')]],
  ])('leaves a call that %s as it was', (_name, messages) => {
    expect(summarizeWrittenContent(messages)).toEqual(messages);
  });
});

const FAKE_CTX = { loadSubject: async () => ({ orgRole: 'owner' }) } as unknown as AgentToolContext;

const writeTool: AgentTool<{ path: string; content: string }> = {
  name: 'create_design_file',
  description: 'writes',
  writes: false,
  permission: 'view',
  maxOutputBytes: 1024,
  terminal: false,
  inputSchema: z.object({ path: z.string(), content: z.string() }),
  execute: async (_ctx, { path }) => ({ path }),
};

async function run(script: FakeLlmScript, extra: Partial<RunAgentLoopInput> = {}) {
  const llmClient = createFakeLlmClient(script);
  const loop = runAgentLoop({ llmClient, tools: [writeTool], toolCtx: FAKE_CTX, messages: [{ role: 'user', content: 'go' }], ...extra });
  const events: AgentLoopEvent[] = [];
  let next = await loop.next();
  for (; !next.done; next = await loop.next()) events.push(next.value);
  return { llmClient, events, result: next.value as RunAgentLoopResult };
}

const cut = { type: 'done', finishReason: 'length' } as const;
const stop = { type: 'done', finishReason: 'stop' } as const;

describe('runAgentLoop resends and continues (WO-932)', () => {
  test('resends a summary of what was written and keeps the whole of it in the transcript', async () => {
    const toolCall = call('1', 'create_design_file', { path: 'index.html', content: BIG });

    const { llmClient, result } = await run([[{ type: 'tool_call', toolCall }, { type: 'done', finishReason: 'tool_calls' }], [stop]]);

    expect(JSON.stringify(llmClient.calls[1]!.messages)).not.toContain(BIG);
    expect(result.newMessages[0]!.toolCalls).toEqual([toolCall]);
  });

  test('by default a cut answer ends the turn as truncated', async () => {
    const { llmClient, result } = await run([[{ type: 'token', text: 'half' }, cut]]);

    expect(result.finishReason).toBe('truncated');
    expect(llmClient.calls).toHaveLength(1);
  });

  test('asks a cut answer to go on, without persisting the request', async () => {
    const { llmClient, result } = await run([[{ type: 'token', text: 'half' }, cut], [{ type: 'token', text: 'rest' }, stop]], { maxContinuations: 2 });

    expect(result.finishReason).toBe('stop');
    expect(llmClient.calls[1]!.messages.at(-1)).toMatchObject({ role: 'user', content: expect.stringContaining('límite de salida') });
    expect(result.newMessages.map((m) => [m.role, m.content])).toEqual([
      ['assistant', 'half'],
      ['assistant', 'rest'],
    ]);
  });

  test('does not run a cut tool call, says why, and resends valid arguments', async () => {
    const broken = { id: '1', name: 'create_design_file', argumentsJson: '{"path":"a.html","content":"<p' };

    const { llmClient, events, result } = await run([[{ type: 'tool_call', toolCall: broken }, cut], [stop]], { maxContinuations: 1 });

    expect(events.find((e) => e.type === 'tool_result')).toMatchObject({ ok: false, resultJson: expect.stringContaining('output_cut') });
    expect(llmClient.calls[1]!.messages.find((m) => m.role === 'assistant')!.toolCalls![0]!.argumentsJson).toBe('{}');
    expect(toolCallSequenceIssues(llmClient.calls[1]!.messages)).toEqual([]);
    expect(result.finishReason).toBe('stop');
  });

  test('gives up after the continuations it was allowed', async () => {
    const { llmClient, result } = await run([[cut], [cut], [cut]], { maxContinuations: 2 });

    expect(result.finishReason).toBe('truncated');
    expect(llmClient.calls).toHaveLength(3);
    // Only the answer it gave up on is kept, as in any truncated turn.
    expect(result.newMessages).toEqual([{ role: 'assistant', content: '' }]);
  });
});

describe('runAgentLoop and a tool call cut mid way', () => {
  const broken = { id: '1', name: 'create_design_file', argumentsJson: '{"path":"a.html","content":"<p' };
  const cutCall = [{ type: 'tool_call', toolCall: broken }, cut] as const;

  test('with no continuation left it ends truncated, says why, and keeps arguments a provider accepts', async () => {
    const { events, result } = await run([[...cutCall]]);

    expect(result.finishReason).toBe('truncated');
    expect(events.find((e) => e.type === 'tool_result')).toMatchObject({ ok: false, resultJson: expect.stringContaining('output_cut') });
    expect(result.newMessages[0]!.toolCalls![0]!.argumentsJson).toBe('{}');
    expect(result.newMessages.map((m) => m.role)).toEqual(['assistant', 'tool']);
  });

  test('says what the caller wants said when it asks it to go on', async () => {
    const { llmClient, result } = await run([[...cutCall], [stop]], { maxContinuations: 1, continueInstruction: 'partilo en cambios chicos' });

    expect(llmClient.calls[1]!.messages.at(-1)).toEqual({ role: 'user', content: 'partilo en cambios chicos' });
    expect(result.newMessages[0]!.toolCalls![0]!.argumentsJson).toBe('{}');
  });
});

describe('runAgentLoop output cap per call', () => {
  test('a high cap is bounded by what is left of the turn budget', async () => {
    const { llmClient } = await run([[stop]], { maxCompletionTokensPerCall: 393_216, maxTokensPerTurn: 160_000 });

    expect(llmClient.calls[0]!.maxTokens).toBeGreaterThan(150_000);
    expect(llmClient.calls[0]!.maxTokens).toBeLessThan(160_000);
  });

  test('is the model’s own when the budget is larger than it', async () => {
    const { llmClient } = await run([[stop]], { maxCompletionTokensPerCall: 393_216, maxTokensPerTurn: 1_600_000 });

    expect(llmClient.calls[0]!.maxTokens).toBe(393_216);
  });
});

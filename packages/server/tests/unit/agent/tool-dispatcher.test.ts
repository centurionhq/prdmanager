/**
 * WO-896 (SDD-140, ADR-012 D5/D11): every tool declares whether it writes, the permission it needs, its
 * output cap and whether it ends the turn, and the dispatcher and the loop enforce it. No database.
 */
import { describe, expect, test, vi } from 'vitest';
import { z } from 'zod';
import type { PermissionSubject } from '@prdm/contracts';
import { runAgentLoop, toolCallSequenceIssues, type AgentLoopEvent, type RunAgentLoopResult } from '../../../src/agent/agent-loop.js';
import { createFakeLlmClient, type FakeLlmScript } from '../../../src/agent/fake-llm-client.js';
import type { LlmToolCall } from '../../../src/agent/llm-client.js';
import { ALL_AGENT_TOOLS, executeAgentTool, type AgentTool, type AgentToolContext } from '../../../src/agent/tools/index.js';
import { proposeEditTool } from '../../../src/agent/tools/propose-edit.js';
import { readDocumentTool } from '../../../src/agent/tools/read-document.js';
import { validateDocumentTool } from '../../../src/agent/tools/validate-document.js';

const EDITOR: PermissionSubject = { orgRole: 'member', projectRole: 'editor' };
const VIEWER: PermissionSubject = { orgRole: 'member', projectRole: 'viewer' };

function context(subject: PermissionSubject, document?: Partial<NonNullable<AgentToolContext['document']>>): AgentToolContext {
  return { loadSubject: async () => subject, ...(document ? { document, loadDocument: async () => document } : {}) } as unknown as AgentToolContext;
}

function tool(overrides: Partial<AgentTool> = {}): AgentTool {
  return {
    name: 'probe',
    description: 'probe',
    inputSchema: z.object({}),
    writes: false,
    permission: 'view',
    maxOutputBytes: 1024,
    terminal: false,
    execute: async () => ({ done: true }),
    ...overrides,
  };
}

const call = (ctx: AgentToolContext, probe: AgentTool) => executeAgentTool(ctx, [probe], probe.name, '{}');
const errorCode = (resultJson: string): string => (JSON.parse(resultJson) as { error: { code: string } }).error.code;

describe('executeAgentTool enforces the tool declaration', () => {
  test('refuses, without running it, a tool whose permission the caller lacks', async () => {
    const execute = vi.fn(async () => ({}));
    const result = await call(context(VIEWER), tool({ permission: 'use_agent', execute }));

    expect(result.ok).toBe(false);
    expect(errorCode(result.resultJson)).toBe('forbidden');
    expect(execute).not.toHaveBeenCalled();
  });

  test.each([
    ['archived', { origin: 'collab', workflowState: 'archived' }],
    ['generated', { origin: 'generated', workflowState: 'draft' }],
    ['gone', null],
  ] as const)('refuses a writing tool when the document became %s after the turn started', async (_label, current) => {
    const execute = vi.fn(async () => ({}));
    const ctx = { ...context(EDITOR, { origin: 'collab', workflowState: 'draft' }), loadDocument: async () => current } as unknown as AgentToolContext;

    const result = await call(ctx, tool({ writes: true, permission: 'edit_document', execute }));

    expect(errorCode(result.resultJson)).toBe('document_read_only');
    expect(execute).not.toHaveBeenCalled();
  });

  test('re-reads the permission on every call', async () => {
    let subject = EDITOR;
    const ctx = { loadSubject: async () => subject } as unknown as AgentToolContext;
    const probe = tool({ permission: 'edit_document' });

    expect((await call(ctx, probe)).ok).toBe(true);
    subject = VIEWER;
    expect((await call(ctx, probe)).ok).toBe(false);
  });

  test('caps the output at the tool’s own declared size', async () => {
    const result = await call(context(EDITOR), tool({ maxOutputBytes: 10, execute: async () => ({ text: 'x'.repeat(100) }) }));

    expect(result.resultJson.startsWith('{"text":"x\n')).toBe(true);
    expect(result.resultJson).toContain('exceeded 10 bytes');
  });

  test.each([{ origin: 'generated', workflowState: 'draft' }, { origin: 'collab', workflowState: 'archived' }] as const)(
    'a tool that writes never runs on a frozen document (%o)',
    async (document) => {
      const execute = vi.fn(async () => ({}));
      const result = await call(context(EDITOR, document), tool({ writes: true, execute }));

      expect(errorCode(result.resultJson)).toBe('document_read_only');
      expect(execute).not.toHaveBeenCalled();
    },
  );

  test('a tool that only reads still runs on a frozen document', async () => {
    expect((await call(context(EDITOR, { origin: 'generated', workflowState: 'draft' }), tool())).ok).toBe(true);
  });

  test('flags the end of the turn only when a terminal tool succeeds', async () => {
    expect((await call(context(EDITOR), tool({ terminal: true }))).terminal).toBe(true);
    expect((await call(context(EDITOR), tool())).terminal).toBeUndefined();
    const failing = tool({
      terminal: true,
      execute: async () => {
        throw new Error('boom');
      },
    });
    expect((await call(context(EDITOR), failing)).terminal).toBeUndefined();
  });
});

describe('the document is optional in the tool context', () => {
  test.each([
    [readDocumentTool.name, '{}'],
    [validateDocumentTool.name, '{}'],
    [proposeEditTool.name, '{"summary":"s","edits":[{"expectedText":"a","replacement":"b"}]}'],
  ])('%s answers no_document instead of failing', async (name, argumentsJson) => {
    const result = await executeAgentTool(context(EDITOR), ALL_AGENT_TOOLS, name, argumentsJson);
    expect(errorCode(result.resultJson)).toBe('no_document');
  });

  test('only propose_edit writes, and no tool of the editor panel ends the turn', () => {
    expect(ALL_AGENT_TOOLS.filter((t) => t.writes).map((t) => t.name)).toEqual(['propose_edit']);
    expect(proposeEditTool.permission).toBe('use_agent');
    expect(ALL_AGENT_TOOLS.filter((t) => t !== proposeEditTool).every((t) => t.permission === 'view')).toBe(true);
    expect(ALL_AGENT_TOOLS.some((t) => t.terminal)).toBe(false);
  });
});

describe('a terminal tool ends the turn with awaiting_user', () => {
  const toolCall = (id: string, name: string): LlmToolCall => ({ id, name, argumentsJson: '{}' });
  const asks = (...calls: LlmToolCall[]): FakeLlmScript[number] => [...calls.map((c) => ({ type: 'tool_call' as const, toolCall: c })), { type: 'done', finishReason: 'tool_calls' }];

  async function run(script: FakeLlmScript, tools: AgentTool[]) {
    const llmClient = createFakeLlmClient(script);
    const loop = runAgentLoop({ llmClient, tools, toolCtx: context(EDITOR), messages: [{ role: 'user', content: 'go' }] });
    const events: AgentLoopEvent[] = [];
    let step = await loop.next();
    while (!step.done) {
      events.push(step.value);
      step = await loop.next();
    }
    return { llmClient, events, result: step.value as RunAgentLoopResult };
  }

  test('stops without calling the model again and leaves later tool calls unrun', async () => {
    const later = vi.fn(async () => ({}));
    const { llmClient, events, result } = await run(
      [asks(toolCall('1', 'ask'), toolCall('2', 'later'))],
      [tool({ name: 'ask', terminal: true }), tool({ name: 'later', execute: later })],
    );

    expect(result.finishReason).toBe('awaiting_user');
    expect(events.at(-1)).toEqual({ type: 'done', finishReason: 'awaiting_user' });
    expect(llmClient.calls).toHaveLength(1);
    expect(later).not.toHaveBeenCalled();
    expect(toolCallSequenceIssues(result.newMessages)).toEqual([]);
    // Skipped, not failed: no `toolOk: false` to persist and no `ok: false` on the stream.
    expect(result.newMessages.at(-1)).toMatchObject({ role: 'tool', toolCallId: '2' });
    expect(result.newMessages.at(-1)!.toolOk).toBeUndefined();
    expect(events.filter((e) => e.type === 'tool_result').at(-1)).toMatchObject({ toolCall: { id: '2' }, ok: true, skipped: true });
  });

  test('a failed terminal tool lets the model try again', async () => {
    const { llmClient, result } = await run(
      [asks(toolCall('1', 'ask')), [{ type: 'token', text: 'ok' }, { type: 'done', finishReason: 'stop' }]],
      [tool({ name: 'ask', terminal: true, permission: 'publish' })],
    );

    expect(result.finishReason).toBe('stop');
    expect(llmClient.calls).toHaveLength(2);
  });
});

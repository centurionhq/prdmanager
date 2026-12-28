import { describe, expect, it } from 'vitest';
import type { ConstruirConversationDetail, ConstruirEvent } from '@prdm/contracts';
import { INITIAL_STATE, turnReducer, type ConstruirAction, type ConstruirState } from '../../src/routes/construir/turn-reducer.js';

const toolCall = { id: 'call-1', name: 'edit_draft', argumentsJson: '{}' };

function run(actions: ConstruirAction[], from: ConstruirState = INITIAL_STATE): ConstruirState {
  return actions.reduce(turnReducer, from);
}

const events = (...list: ConstruirEvent[]): ConstruirAction[] => list.map((event) => ({ type: 'event', event }));

describe('turnReducer (WO-909)', () => {
  it('adds what the person sent and marks the turn busy', () => {
    const state = run([{ type: 'send', text: 'Hola' }]);
    expect(state.items).toEqual([{ kind: 'user', id: 'local-1', text: 'Hola' }]);
    expect(state.busy).toBe(true);
  });

  it('accumulates tokens into one agent message and never mutates the previous state', () => {
    const first = run(events({ type: 'message_start' }, { type: 'token', text: 'Ho' }));
    const second = run(events({ type: 'token', text: 'la' }), first);
    expect(second.items).toEqual([{ kind: 'agent', id: 'local-1', text: 'Hola' }]);
    expect(first.items).toEqual([{ kind: 'agent', id: 'local-1', text: 'Ho' }]);
  });

  it('tracks a tool call until its result and starts a new message after it', () => {
    const running = run(events({ type: 'token', text: 'Voy.' }, { type: 'tool_call', toolCall }));
    expect(running.items[1]).toEqual({ kind: 'activity', id: 'call-1', toolName: 'edit_draft', status: 'running' });
    const after = run(events({ type: 'tool_result', toolCall, resultJson: '{}', ok: true }, { type: 'token', text: 'Listo.' }), running);
    expect(after.items.map((item) => item.kind)).toEqual(['agent', 'activity', 'agent']);
    expect(after.items[1]).toMatchObject({ status: 'done' });
  });

  it('records why a tool failed, and a skipped call as skipped', () => {
    const failed = run(events({ type: 'tool_call', toolCall }, { type: 'tool_result', toolCall, resultJson: '{"error":{"code":"text_not_found"}}', ok: false }));
    expect(failed.items[0]).toMatchObject({ status: 'failed', errorCode: 'text_not_found' });
    const skipped = run(events({ type: 'tool_call', toolCall }, { type: 'tool_result', toolCall, resultJson: 'x', ok: false, skipped: true }));
    expect(skipped.items[0]).toMatchObject({ status: 'skipped' });
  });

  it('keeps the plan, the card, the requirements and each edit once', () => {
    const plan = { tasks: [{ id: 't1', title: 'Escribir', status: 'pending' as const }] };
    const card = { id: 'c1', kind: 'confirm' as const, action: 'create_draft' as const, documentKind: 'BC' as const, title: 'Avisos' };
    const requirements = { docId: 'BC-014', publishable: false, issues: [] };
    const edit = { id: 'e1', docId: 'BC-014', summary: 'Escribió', before: '', after: 'x', undone: false };
    const state = run(events({ type: 'plan', plan }, { type: 'card', card }, { type: 'requirements', requirements }, { type: 'document_edit', edit }, { type: 'document_edit', edit: { ...edit, undone: true } }));
    expect(state).toMatchObject({ plan, card, requirements, edits: [{ ...edit, undone: true }] });
  });

  it('keeps how long the server says the turn has run, and that the model is thinking', () => {
    const state = run(events({ type: 'reasoning', chars: 40 }, { type: 'heartbeat', elapsedMs: 9000 }));
    expect(state).toMatchObject({ reasoningChars: 40, elapsedMs: 9000 });
  });

  it('ends the turn on done, and on error keeps the message', () => {
    const state = run([{ type: 'send', text: 'a' }, ...events({ type: 'error', code: 'llm_error', message: 'boom' }, { type: 'done', finishReason: 'error' })]);
    expect(state).toMatchObject({ busy: false, finishReason: 'error', error: { code: 'llm_error', message: 'boom' } });
  });

  it('treats a stream that closes without done as an interrupted turn, and a finished one as finished', () => {
    expect(run([{ type: 'send', text: 'a' }, { type: 'stream_closed' }])).toMatchObject({ busy: false, finishReason: 'error' });
    expect(run([{ type: 'send', text: 'a' }, ...events({ type: 'done', finishReason: 'stop' }), { type: 'stream_closed' }]).finishReason).toBe('stop');
  });

  it('leaves unfinished tools as skipped when the person stops', () => {
    const state = run([{ type: 'send', text: 'a' }, ...events({ type: 'tool_call', toolCall }), { type: 'stopped' }]);
    expect(state).toMatchObject({ busy: false, finishReason: 'aborted' });
    expect(state.items[1]).toMatchObject({ status: 'skipped' });
  });

  it('a failed request ends the turn with its error', () => {
    const state = run([{ type: 'send', text: 'a' }, { type: 'failed', code: 'rate_limited', message: 'no budget' }]);
    expect(state).toMatchObject({ busy: false, error: { code: 'rate_limited', message: 'no budget' } });
  });

  it('a new message clears the previous ending, error and card', () => {
    const card = { id: 'c1', kind: 'confirm' as const, action: 'create_feedback' as const, title: 't', body: 'b' };
    const state = run([...events({ type: 'card', card }, { type: 'done', finishReason: 'awaiting_user' }), { type: 'send', text: 'otra cosa' }]);
    expect(state).toMatchObject({ card: null, finishReason: null, error: null });
  });

  it('restores a saved conversation: messages, tool activity, plan and the pending card', () => {
    const base = { toolCalls: null, toolCallId: null, toolName: null, toolOk: null, finishReason: null, createdAt: '2026-12-28T00:00:00Z' };
    const detail: ConstruirConversationDetail = {
      conversation: { id: 'conv', title: null, documentId: null, docId: null, createdAt: base.createdAt, updatedAt: base.createdAt },
      messages: [
        { ...base, id: 'm1', role: 'user', content: 'Hola' },
        { ...base, id: 'm2', role: 'assistant', content: '', toolCalls: [toolCall] },
        { ...base, id: 'm3', role: 'tool', content: '{"error":{"code":"forbidden"}}', toolCallId: 'call-1', toolName: 'edit_draft', toolOk: false },
        { ...base, id: 'm4', role: 'assistant', content: 'Listo', finishReason: 'stop' },
      ],
      plan: { tasks: [] },
      card: null,
    };
    const state = run([{ type: 'hydrate', detail }]);
    expect(state.items).toEqual([
      { kind: 'user', id: 'm1', text: 'Hola' },
      { kind: 'activity', id: 'm3', toolName: 'edit_draft', status: 'failed', errorCode: 'forbidden' },
      { kind: 'agent', id: 'm4', text: 'Listo' },
    ]);
    expect(state).toMatchObject({ finishReason: 'stop', busy: false, plan: { tasks: [] } });
  });
});

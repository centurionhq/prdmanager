/** WO-1442 — what each turn and the conversation have spent, live and after reloading. */
import { describe, expect, it } from 'vitest';
import { construirMessageSchema, type ConstruirConversationDetail } from '@prdm/contracts';
import { INITIAL_STATE, turnReducer, type ConstruirState } from '../../src/routes/construir/turn-reducer.js';

const message = (id: string, role: 'user' | 'assistant', totalTokens: number | null) =>
  construirMessageSchema.parse({ id, role, content: id, toolCalls: null, toolCallId: null, toolName: null, toolOk: null, finishReason: null, createdAt: '2027-01-02T00:00:00.000Z', totalTokens });

const spent = (state: ConstruirState) => state.items.filter((item) => item.kind === 'spent').map(({ turn, total }) => [turn, total]);

const saved = { plan: null, card: null, messages: [message('u1', 'user', null), message('a1', 'assistant', 100), message('a2', 'assistant', 50), message('u2', 'user', null), message('a3', 'assistant', 30)] } as unknown as ConstruirConversationDetail;

describe('turn spend', () => {
  it('adds up each saved turn and the conversation so far', () => {
    const state = turnReducer(INITIAL_STATE, { type: 'hydrate', detail: saved });

    expect(spent(state)).toEqual([[150, 150], [30, 180]]);
    expect(state.items.map((item) => item.kind)).toEqual(['user', 'agent', 'agent', 'spent', 'user', 'agent', 'spent']);
  });

  it('adds the calls of a live turn to what the conversation had', () => {
    const usage = { type: 'usage', promptTokens: 8, completionTokens: 2, totalTokens: 10 } as const;
    let state = turnReducer(INITIAL_STATE, { type: 'hydrate', detail: saved });
    state = turnReducer(state, { type: 'send', text: 'seguí' });
    for (const event of [usage, { type: 'token', text: 'listo' } as const, usage, { type: 'done', finishReason: 'stop' } as const]) {
      state = turnReducer(state, { type: 'event', event });
    }

    expect(spent(state).at(-1)).toEqual([20, 200]);
    expect(state.items.at(-1)?.kind).toBe('spent');
  });
});

describe('a call left unrun', () => {
  it('reads as not run after reloading, not as failed', () => {
    const left = { ...message('t1', 'assistant', null), role: 'tool' as const, toolName: 'set_plan', toolOk: false, content: '{"skipped":true,"message":"not run"}' };
    const state = turnReducer(INITIAL_STATE, { type: 'hydrate', detail: { plan: null, card: null, messages: [left] } as unknown as ConstruirConversationDetail });

    expect(state.items).toEqual([expect.objectContaining({ kind: 'activity', status: 'skipped' })]);
  });
});

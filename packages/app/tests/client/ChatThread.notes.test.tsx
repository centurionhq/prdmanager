/** Canvas states 09 and 11: what was done by hand, and a write that had to be tried again. */
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ChatThread } from '../../src/components/ChatThread/ChatThread.js';
import { INITIAL_STATE, turnReducer, type ThreadItem } from '../../src/routes/construir/turn-reducer.js';

const thread = (items: readonly ThreadItem[]) => render(<ChatThread items={items} busy={false} elapsedMs={0} reasoningChars={0} finishReason={null} error={null} />);
const tried = (id: string, ok: boolean): ThreadItem => ({ kind: 'activity', id, toolName: 'edit_design_element', status: ok ? 'done' : 'failed', ...(ok ? {} : { errorCode: 'version_conflict' }) });

describe('lines of the conversation about the canvas', () => {
  it('says what was changed by hand, where it happened', () => {
    const state = turnReducer(INITIAL_STATE, { type: 'note', text: 'Ana editó el botón a mano · versión 6', status: 'skipped' });
    thread(state.items);
    expect(screen.getByText('Ana editó el botón a mano · versión 6')).toBeTruthy();
  });

  it('says the screen had changed and was tried again', () => {
    thread([tried('1', false), tried('2', true)]);
    expect(screen.getByText('La pantalla cambió: la releyó y probó otra vez')).toBeTruthy();
    expect(screen.queryByText('version_conflict')).toBeNull();
  });

  it('says nothing was saved when it had changed again', () => {
    thread([tried('1', false), tried('2', false)]);
    expect(screen.getByText('Volvió a cambiar. No se guardó nada')).toBeTruthy();
  });

  it('keeps a lone refusal as the tool said it, and does not join two turns', () => {
    thread([tried('1', false), { kind: 'user', id: 'u', text: 'otra' }, tried('2', true)]);
    expect(screen.getByText('No se pudo: cambiar el elemento')).toBeTruthy();
  });
});

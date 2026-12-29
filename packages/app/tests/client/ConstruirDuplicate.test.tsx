// @vitest-environment jsdom
/** WO-963: the card with the name of the copy, what the person reads of it, and taking the copy back. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { ConstruirCard, ConstruirMessage } from '@prdm/contracts';
import * as api from '../../src/api/construir.js';
import { answerText, readableMessages } from '../../src/routes/construir/card-reading.js';
import { DesignChanges } from '../../src/routes/construir/DesignChanges.js';
import { DuplicateCard } from '../../src/routes/construir/DuplicateCard.js';
import type { ConstruirState } from '../../src/routes/construir/turn-reducer.js';

afterEach(cleanup);

const card: Extract<ConstruirCard, { action: 'duplicate_design' }> = {
  id: 'c1', kind: 'confirm', action: 'duplicate_design', title: 'Panel (copia)', designId: '00000000-0000-4000-8000-000000000000', sourceTitle: 'Panel', version: 3,
};

describe('DuplicateCard', () => {
  test('confirms with the name as it was left, and says what the copy lacks', () => {
    const onAnswer = vi.fn();
    render(<DuplicateCard card={card} onAnswer={onAnswer} disabled={false} />);

    expect(screen.getByText('Se copia la versión actual (3). La copia queda sin documento y sin versión aprobada.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Nombre de la copia'), { target: { value: '  Panel compacto ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Duplicar' }));

    expect(onAnswer).toHaveBeenCalledWith({ cardId: 'c1', kind: 'confirm', confirmed: true, name: 'Panel compacto' });
  });

  test('a copy needs a name', () => {
    render(<DuplicateCard card={card} onAnswer={() => {}} disabled={false} />);
    fireEvent.change(screen.getByLabelText('Nombre de la copia'), { target: { value: ' ' } });

    expect(screen.getByRole('button', { name: 'Duplicar' })).toHaveProperty('disabled', true);
  });

  test('the person reads which design they duplicated', () => {
    expect(answerText(card, { cardId: 'c1', kind: 'confirm', confirmed: true })).toBe('Sí, duplicá «Panel».');
    expect(answerText(card, { cardId: 'c1', kind: 'confirm', confirmed: false })).toBe('No, no dupliques «Panel».');
  });
});

describe('a saved conversation with a copy', () => {
  test('words the confirmation without the id of the copy', () => {
    const at = { createdAt: '2026-12-29T00:00:00.000Z' };
    const messages = [
      { id: '1', role: 'assistant', content: '', toolCalls: [{ id: 't1', name: 'propose_duplicate', argumentsJson: '{}' }], ...at },
      { id: '2', role: 'tool', content: '{"proposed":"duplicate","title":"Panel (copia)","sourceTitle":"Panel","version":3}', toolName: 'propose_duplicate', toolCallId: 't1', toolOk: true, ...at },
      { id: '3', role: 'user', content: 'Confirmé: se creó la copia 00000000-0000-4000-8000-000000000001.', ...at },
    ] as unknown as ConstruirMessage[];

    expect(readableMessages(messages)[2]!.content).toBe('Confirmé: se creó la copia de «Panel».');
  });
});

describe('the copy in the chat', () => {
  test('says where it comes from and «Deshacer» takes it off the board', async () => {
    const discard = vi.spyOn(api, 'discardDesignCopy').mockResolvedValue();
    const onChanged = vi.fn();
    const state = { designEdits: [], designWork: null, items: [], busy: false, error: null, finishReason: 'stop', copy: { designId: 'd2', title: 'Panel (copia)', sourceTitle: 'Panel', version: 3 } };
    render(
      <DesignChanges orgSlug="o" projectSlug="p" conversationId="k" designs={[]} state={state as unknown as ConstruirState} label={() => undefined} onChanged={onChanged} onVersions={() => {}} onRetry={() => {}} onUnlocked={() => {}} />,
    );

    expect(screen.getByText('Creó «Panel (copia)»')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Deshacer/ }));

    await waitFor(() => expect(screen.getByText('«Panel (copia)» salió del lienzo.')).toBeTruthy());
    expect(discard).toHaveBeenCalledWith('o', 'p', 'k', 'd2');
    expect(onChanged).toHaveBeenCalled();
  });
});

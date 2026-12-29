/**
 * WO-1049 (SDD-154, canvas `Construir-Catalogo-Memoria.dc.html`): the cards that remember and forget a
 * preference, and how their answers read in the thread.
 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ConstruirCard, ConstruirMessage } from '@prdm/contracts';
import { answerText, readableMessages } from '../../src/routes/construir/card-reading.js';
import { PreferenceCard } from '../../src/routes/construir/PreferenceCard.js';

const SAVE = { id: 'c1', kind: 'confirm', action: 'save_preference', title: 'Recordar preferencia', text: 'Usar tablas densas.' } satisfies ConstruirCard;
const FORGET = { id: 'c2', kind: 'confirm', action: 'forget_preference', title: 'Borrar preferencia', preferenceId: '00000000-0000-4000-8000-000000000001', text: 'Usar tablas densas.' } satisfies ConstruirCard;

describe('PreferenceCard (WO-1049)', () => {
  it('sends the text as the person left it', async () => {
    const onAnswer = vi.fn();
    render(<PreferenceCard card={SAVE} onAnswer={onAnswer} disabled={false} />);
    expect(screen.getByRole('form', { name: 'Recordar preferencia' })).toBeTruthy();
    expect(screen.getByText('La ve todo el proyecto. No cambia permisos.')).toBeTruthy();
    const field = screen.getByRole('textbox', { name: 'Texto' });
    await userEvent.clear(field);
    expect((screen.getByRole('button', { name: 'Recordar' }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(field, 'Tablas densas en paneles.');
    await userEvent.click(screen.getByRole('button', { name: 'Recordar' }));
    expect(onAnswer).toHaveBeenCalledWith({ cardId: 'c1', kind: 'confirm', confirmed: true, text: 'Tablas densas en paneles.' });
  });

  it('shows the whole text before it is accepted, and sends it as one line', async () => {
    const onAnswer = vi.fn();
    render(<PreferenceCard card={SAVE} onAnswer={onAnswer} disabled={false} />);
    const field = screen.getByRole('textbox', { name: 'Texto' });
    expect(field.tagName).toBe('TEXTAREA');
    await userEvent.type(field, '{Enter}Sin scroll.');
    await userEvent.click(screen.getByRole('button', { name: 'Recordar' }));
    expect(onAnswer).toHaveBeenCalledWith({ cardId: 'c1', kind: 'confirm', confirmed: true, text: 'Usar tablas densas. Sin scroll.' });
  });

  it('can be turned down', async () => {
    const onAnswer = vi.fn();
    render(<PreferenceCard card={SAVE} onAnswer={onAnswer} disabled={false} />);
    await userEvent.click(screen.getByRole('button', { name: 'No recordar' }));
    expect(onAnswer).toHaveBeenCalledWith({ cardId: 'c1', kind: 'confirm', confirmed: false });
  });

  it('asks before forgetting one', async () => {
    const onAnswer = vi.fn();
    render(<PreferenceCard card={FORGET} onAnswer={onAnswer} disabled={false} />);
    expect(screen.getByText('«Usar tablas densas.» Deja de contar desde el próximo turno.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Borrar' }));
    expect(onAnswer).toHaveBeenCalledWith({ cardId: 'c2', kind: 'confirm', confirmed: true });
  });

  it('reads in the thread as what the person decided, live and after reopening', () => {
    expect(answerText(SAVE, { cardId: 'c1', kind: 'confirm', confirmed: true })).toBe('Sí, recordalo.');
    expect(answerText(SAVE, { cardId: 'c1', kind: 'confirm', confirmed: false })).toBe('No, no lo recuerdes.');
    expect(answerText(FORGET, { cardId: 'c2', kind: 'confirm', confirmed: true })).toBe('Sí, borrala.');

    const base = { toolCalls: null, toolCallId: null, toolName: null, toolOk: null, finishReason: null, createdAt: '2026-12-29T00:00:00Z' };
    const saved: ConstruirMessage[] = [
      { ...base, id: 'a', role: 'assistant', content: '', toolCalls: [{ id: 't1', name: 'propose_preference', argumentsJson: '{"text":"Usar tablas densas."}' }] },
      { ...base, id: 'b', role: 'tool', content: '{"proposed":"preference"}', toolCallId: 't1', toolName: 'propose_preference', toolOk: true },
      { ...base, id: 'c', role: 'user', content: 'No, no lo crees.' },
    ];
    expect(readableMessages(saved).at(-1)!.content).toBe('No, no lo recuerdes.');
    const forgot: ConstruirMessage[] = [
      { ...base, id: 'a', role: 'assistant', content: '', toolCalls: [{ id: 't2', name: 'propose_forget_preference', argumentsJson: `{"preferenceId":"${FORGET.preferenceId}"}` }] },
      { ...base, id: 'b', role: 'tool', content: '{"proposed":"forget_preference","text":"Usar tablas densas."}', toolCallId: 't2', toolName: 'propose_forget_preference', toolOk: true },
      { ...base, id: 'c', role: 'user', content: 'Confirmé: se borró la preferencia.' },
    ];
    expect(readableMessages(forgot).at(-1)!.content).toBe('Confirmé: se borró la preferencia.');
  });
});

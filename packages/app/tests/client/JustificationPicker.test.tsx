/** WO-987: the person says what justifies the business case, from what exists or in their own words. */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { JustificationPicker } from '../../src/components/JustificationPicker/JustificationPicker.js';

const CANDIDATES = [
  { id: 'FB-001', kind: 'FB' as const, title: 'Se atrasan las órdenes' },
  { id: 'ART-002', kind: 'ART' as const, title: 'Entrevista a depósito' },
];

function open(props: Partial<Parameters<typeof JustificationPicker>[0]> = {}) {
  const onSubmit = vi.fn().mockResolvedValue(undefined);
  const onClose = vi.fn();
  render(<JustificationPicker open candidates={CANDIDATES} canRegister onSubmit={onSubmit} onClose={onClose} {...props} />);
  return { onSubmit, onClose };
}

const confirm = () => screen.getByRole('button', { name: 'Usar como justificación' }) as HTMLButtonElement;

describe('JustificationPicker', () => {
  it('sends the ones the person ticks, and closes', async () => {
    const { onSubmit, onClose } = open();
    expect(confirm().disabled).toBe(true);
    await userEvent.click(screen.getByRole('checkbox', { name: /Entrevista a depósito/ }));
    await userEvent.click(confirm());

    expect(onSubmit).toHaveBeenCalledWith({ ids: ['ART-002'] });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('filters the list by what is typed', async () => {
    open();
    await userEvent.type(screen.getByRole('searchbox'), 'FB-001');
    expect(screen.queryByRole('checkbox', { name: /Entrevista/ })).toBeNull();
    expect(screen.getByRole('checkbox', { name: /Se atrasan/ })).toBeTruthy();
  });

  it('registers the person’s own words', async () => {
    const { onSubmit } = open({ candidates: [] });
    await userEvent.type(screen.getByRole('textbox', { name: 'Contalo con tus palabras' }), 'Preguntan cada semana');
    await userEvent.click(screen.getByRole('button', { name: 'Registrar y usar' }));

    expect(onSubmit).toHaveBeenCalledWith({ text: 'Preguntan cada semana' });
  });

  it('offers no writing without permission to submit feedback', () => {
    open({ canRegister: false });
    expect(screen.queryByRole('textbox', { name: 'Contalo con tus palabras' })).toBeNull();
  });

  it('keeps what was typed and says why when it fails', async () => {
    const { onClose } = open({ onSubmit: vi.fn().mockRejectedValue(new Error('down')) });
    const words = screen.getByRole('textbox', { name: 'Contalo con tus palabras' }) as HTMLTextAreaElement;
    await userEvent.type(words, 'Preguntan');
    await userEvent.click(screen.getByRole('button', { name: 'Registrar y usar' }));

    expect((await screen.findByRole('alert')).textContent).toBeTruthy();
    expect(words.value).toBe('Preguntan');
    expect(onClose).not.toHaveBeenCalled();
  });
});

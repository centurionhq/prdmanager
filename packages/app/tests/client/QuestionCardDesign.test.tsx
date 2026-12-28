/** WO-940: the confirmation before a design is generated. */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ConstruirCard } from '@prdm/contracts';
import { QuestionCard } from '../../src/components/QuestionCard/QuestionCard';

const card: ConstruirCard = { id: 'c1', kind: 'confirm', action: 'generate_design', title: 'Tablero de atrasos', designKind: 'dashboard', brief: 'Las órdenes atrasadas.' };

describe('QuestionCard: design proposal', () => {
  it('says what will be generated and sends the confirmation', async () => {
    const onAnswer = vi.fn();
    render(<QuestionCard card={card} onAnswer={onAnswer} />);

    expect(screen.getByRole('group', { name: 'Generar un diseño: tablero' })).toBeTruthy();
    expect(screen.getByText('Tablero de atrasos')).toBeTruthy();
    expect(screen.getByText('Las órdenes atrasadas.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Generar diseño' }));

    expect(onAnswer).toHaveBeenCalledWith({ cardId: 'c1', kind: 'confirm', confirmed: true });
  });

  it('says it changes a design that exists', () => {
    render(<QuestionCard card={{ ...card, designId: '0b0e5c1e-4a3b-4c55-9d5e-2f6a1d3c9b11' }} onAnswer={vi.fn()} />);

    expect(screen.getByRole('group', { name: 'Cambiar el diseño' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cambiar diseño' })).toBeTruthy();
  });
});

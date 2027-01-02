/** WO-1436 — several designs on one card, checked against the queue and today's quota. */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { construirCardSchema } from '@prdm/contracts';
import { QuestionCard } from '../../../src/components/QuestionCard/QuestionCard.js';

const design = (title: string) => ({ title, designKind: 'web_prototype' as const, brief: `Pantalla ${title}.` });
const CARD = construirCardSchema.parse({ id: 'card-1', kind: 'confirm', action: 'generate_design', ...design('General'), alsoDesigns: [design('Miembros'), design('Auditoría')] });

function renderCard(room: { queue: number; screens: number }) {
  const onAnswer = vi.fn();
  render(<QuestionCard card={CARD} onAnswer={onAnswer} room={room} />);
  return onAnswer;
}

const accept = () => screen.getByRole('button', { name: 'Generar 3 diseños' }) as HTMLButtonElement;

describe('QuestionCard — several designs', () => {
  it('lists each design and confirms them all with one click', async () => {
    const onAnswer = renderCard({ queue: 5, screens: 3 });

    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    expect(screen.getByText(/alcanza para las 3 pantallas/)).toBeTruthy();
    await userEvent.setup().click(accept());
    expect(onAnswer).toHaveBeenCalledWith({ cardId: 'card-1', kind: 'confirm', confirmed: true });
  });

  it('warns when the quota covers only some and still lets them be asked', () => {
    renderCard({ queue: 5, screens: 2 });

    expect(screen.getByRole('status').textContent).toBe('El cupo de diseño de hoy alcanza para 2 de las 3 pantallas: se encolan solo las primeras 2.');
    expect(accept().disabled).toBe(false);
  });

  it('cannot be confirmed when the quota covers none', () => {
    renderCard({ queue: 5, screens: 0 });

    expect(screen.getByRole('status').textContent).toContain('ninguna pantalla');
    expect(accept().disabled).toBe(true);
  });

  it('cannot be confirmed while they do not fit in the queue', () => {
    renderCard({ queue: 2, screens: 3 });

    expect(screen.getByRole('status').textContent).toContain('no entran en la cola');
    expect(accept().disabled).toBe(true);
  });
});

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { construirCardAnswerSchema, type ConstruirCard } from '@prdm/contracts';
import { QuestionCard } from '../../../src/components/QuestionCard/QuestionCard.js';

const QUESTIONS: ConstruirCard = {
  id: 'card-1',
  kind: 'questions',
  questions: [
    { id: 'who', prompt: '¿A quién le duele primero?', options: [{ id: 'owner', label: 'Quien tomó la orden', description: 'La persona asignada' }, { id: 'all', label: 'El equipo' }], recommendedOptionId: 'owner' },
    { id: 'evidence', prompt: '¿Qué evidencia tenés?', options: [{ id: 'fb', label: 'FB-026' }, { id: 'none', label: 'Ninguna' }], recommendedOptionId: 'none', multiple: true },
    { id: 'days', prompt: '¿Cuántos días tarda hoy?', options: [] },
  ],
};

function renderCard(card: ConstruirCard, disabled = false) {
  const onAnswer = vi.fn();
  render(<QuestionCard card={card} onAnswer={onAnswer} disabled={disabled} />);
  return onAnswer;
}

const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;

describe('QuestionCard — questions (WO-911)', () => {
  it('groups each question, marks the recommended option and counts what is answered', async () => {
    renderCard(QUESTIONS);
    expect(screen.getByRole('group', { name: '¿A quién le duele primero?' })).toBeTruthy();
    expect(button(/Quien tomó la orden/).textContent).toContain('Recomendada');
    expect(screen.getByText('0 de 3')).toBeTruthy();
    expect(button('Responder').disabled).toBe(true);
  });

  it('answers with buttons and free text by keyboard, leaving out what was not answered', async () => {
    const onAnswer = renderCard(QUESTIONS);
    const user = userEvent.setup();
    button(/Quien tomó/).focus();
    await user.keyboard(' ');
    expect(button(/Quien tomó/).getAttribute('aria-pressed')).toBe('true');
    await user.click(button('FB-026'));
    await user.click(button(/^Ninguna/));
    expect(screen.getByText('2 de 3')).toBeTruthy();
    await user.click(button('Responder'));
    const answer = onAnswer.mock.calls[0]![0];
    expect(answer).toEqual({ cardId: 'card-1', kind: 'questions', answers: [{ questionId: 'who', optionIds: ['owner'] }, { questionId: 'evidence', optionIds: ['fb', 'none'] }] });
    expect(construirCardAnswerSchema.safeParse(answer).success).toBe(true);
  });

  it('keeps one option per single question, lets it be unpicked and lets writing replace it', async () => {
    const onAnswer = renderCard(QUESTIONS);
    await userEvent.click(button(/Quien tomó/));
    await userEvent.click(button('El equipo'));
    expect(button(/Quien tomó/).getAttribute('aria-pressed')).toBe('false');
    await userEvent.click(button('El equipo'));
    expect(screen.getByText('0 de 3')).toBeTruthy();
    await userEvent.click(button('El equipo'));
    await userEvent.type(screen.getByRole('textbox', { name: 'Otra respuesta: ¿A quién le duele primero?' }), 'El PM');
    await userEvent.type(screen.getByRole('textbox', { name: 'Tu respuesta: ¿Cuántos días tarda hoy?' }), 'Seis');
    await userEvent.click(button('Responder'));
    expect(onAnswer.mock.calls[0]![0].answers).toEqual([{ questionId: 'who', text: 'El PM' }, { questionId: 'days', text: 'Seis' }]);
  });

  it('can take every recommendation at once', async () => {
    const onAnswer = renderCard(QUESTIONS);
    await userEvent.click(button('Usar lo recomendado'));
    expect(onAnswer).toHaveBeenCalledWith({ cardId: 'card-1', kind: 'questions', answers: [{ questionId: 'who', useRecommended: true }, { questionId: 'evidence', useRecommended: true }] });
  });

  it('cannot be answered twice while the answer is on its way', () => {
    renderCard(QUESTIONS, true);
    expect(button(/Quien tomó/).matches(':disabled')).toBe(true);
    expect(button('Usar lo recomendado').disabled).toBe(true);
  });
});

describe('QuestionCard — confirmations (WO-911)', () => {
  it.each([
    ['BC', 'Esto es un caso de negocio'],
    ['PRD', 'Esto es un PRD'],
  ] as const)('asks before creating a %s draft', async (documentKind, heading) => {
    const onAnswer = renderCard({ id: 'c', kind: 'confirm', action: 'create_draft', documentKind, title: 'Avisar atrasos' });
    expect(screen.getByRole('group', { name: heading })).toBeTruthy();
    expect(screen.getByText('Avisar atrasos')).toBeTruthy();
    await userEvent.click(button('Crear borrador'));
    expect(onAnswer).toHaveBeenCalledWith({ cardId: 'c', kind: 'confirm', confirmed: true });
  });

  it('asks before registering a feedback, and accepts a no', async () => {
    const onAnswer = renderCard({ id: 'c', kind: 'confirm', action: 'create_feedback', title: 'Atrasos', body: 'Nadie se entera' });
    expect(screen.getByRole('group', { name: 'Registrar en la bandeja de entrada' })).toBeTruthy();
    expect(screen.getByText('Nadie se entera')).toBeTruthy();
    await userEvent.click(button('Ahora no'));
    expect(onAnswer).toHaveBeenCalledWith({ cardId: 'c', kind: 'confirm', confirmed: false });
  });
});

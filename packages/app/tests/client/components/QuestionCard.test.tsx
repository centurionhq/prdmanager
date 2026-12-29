import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { AGENT_USER_MESSAGE_MAX_LENGTH, construirCardAnswerSchema, type ConstruirCard } from '@prdm/contracts';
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

  it('takes every recommendation at once, with what was written where there is none', async () => {
    const onAnswer = renderCard(QUESTIONS);
    await userEvent.type(screen.getByRole('textbox', { name: 'Tu respuesta: ¿Cuántos días tarda hoy?' }), 'Seis');
    await userEvent.click(button('Usar lo recomendado'));
    expect(onAnswer).toHaveBeenCalledWith({
      cardId: 'card-1',
      kind: 'questions',
      answers: [{ questionId: 'who', useRecommended: true }, { questionId: 'evidence', useRecommended: true }, { questionId: 'days', text: 'Seis' }],
    });
  });

  it('takes the recommendations and leaves the rest open', async () => {
    const onAnswer = renderCard(QUESTIONS);
    await userEvent.click(button('Usar lo recomendado'));
    expect(onAnswer.mock.calls[0]![0].answers).toEqual([{ questionId: 'who', useRecommended: true }, { questionId: 'evidence', useRecommended: true }]);
  });

  it('offers no recommendation where the agent gave none', () => {
    renderCard({ id: 'n', kind: 'questions', questions: [{ id: 'q', prompt: '¿Cuál?', options: [{ id: 'a', label: 'Uno' }, { id: 'b', label: 'Dos' }] }] });
    expect(screen.queryByText('Recomendada')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Usar lo recomendado' })).toBeNull();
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
    ['MRD', 'Esto es un análisis de mercado'],
    ['FR', 'Esto es un feature request'],
    ['SDD', 'Esto es un diseño técnico'],
    ['ADR', 'Esto es una decisión de arquitectura'],
    ['ART', 'Esto es un artefacto'],
  ] as const)('asks before creating a %s draft', async (documentKind, heading) => {
    const onAnswer = renderCard({ id: 'c', kind: 'confirm', action: 'create_draft', documentKind, title: 'Avisar atrasos' });
    // A <legend> sits on the card's border; the heading belongs inside the card.
    expect(screen.getByRole('group', { name: heading }).querySelector('legend')).toBeNull();
    expect(screen.getByText('Avisar atrasos')).toBeTruthy();
    await userEvent.click(button('Crear borrador'));
    expect(onAnswer).toHaveBeenCalledWith({ cardId: 'c', kind: 'confirm', confirmed: true });
  });

  it.each([
    [{ initiativeId: 'BC-001', prdId: 'PRD-002' }, ['Cuelga de BC-001 y PRD-002']],
    [{ initiativeId: 'BC-001', passageException: 'Un solo texto.' }, ['Cuelga de BC-001', 'Sin PRD: Un solo texto.']],
    [{ architects: ['PRD-002', 'FR-003'], impactsPaths: ['packages/app/**', 'docs/**'] }, ['Diseña PRD-002, FR-003', 'Rutas que gobierna: packages/app/**, docs/**']],
    [{ justifiedBy: ['FB-001'] }, ['Justificado por FB-001']],
    [{ providesContextFor: ['BC-001'] }, ['Da contexto a BC-001']],
  ])('shows what the draft will be linked to: %j (WO-1195)', (links, lines) => {
    renderCard({ id: 'c', kind: 'confirm', action: 'create_draft', documentKind: 'FR', title: 'x', ...links });

    for (const line of lines) expect(screen.getByRole('group').textContent).toContain(line);
  });

  it('asks before registering a feedback, and accepts a no', async () => {
    const onAnswer = renderCard({ id: 'c', kind: 'confirm', action: 'create_feedback', title: 'Atrasos', body: 'Nadie se entera' });
    expect(screen.getByRole('group', { name: 'Registrar en la bandeja de entrada' })).toBeTruthy();
    expect(screen.getByText('Nadie se entera')).toBeTruthy();
    await userEvent.click(button('Ahora no'));
    expect(onAnswer).toHaveBeenCalledWith({ cardId: 'c', kind: 'confirm', confirmed: false });
  });
});

describe('QuestionCard — what counts as an answer (WO-911)', () => {
  const written = 'Otra respuesta: ¿A quién le duele primero?';
  const free: ConstruirCard = { id: 'f', kind: 'questions', questions: [{ id: 'days', prompt: '¿Cuántos días?', options: [] }] };

  it('shows the description of an option and caps what can be written', () => {
    renderCard(QUESTIONS);
    expect(button(/Quien tomó/).textContent).toContain('La persona asignada');
    expect((screen.getByRole('textbox', { name: written }) as HTMLInputElement).maxLength).toBe(AGENT_USER_MESSAGE_MAX_LENGTH);
  });

  it('lets writing and picking replace each other', async () => {
    renderCard(QUESTIONS);
    const input = screen.getByRole('textbox', { name: written }) as HTMLInputElement;
    await userEvent.click(button(/Quien tomó/));
    await userEvent.type(input, 'El PM');
    expect(button(/Quien tomó/).getAttribute('aria-pressed')).toBe('false');
    await userEvent.click(button('El equipo'));
    expect(input.value).toBe('');
  });

  it('does not count or send blank text, and names a single question in singular', async () => {
    const onAnswer = renderCard(free);
    expect(screen.getByText('Una pregunta antes de escribir')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Usar lo recomendado' })).toBeNull();
    await userEvent.type(screen.getByRole('textbox'), '   {Enter}');
    expect(screen.getByText('0 de 1')).toBeTruthy();
    fireEvent.submit(screen.getByRole('form'));
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it('starts over when a new card arrives', async () => {
    const { rerender } = render(<QuestionCard card={free} onAnswer={vi.fn()} />);
    await userEvent.type(screen.getByRole('textbox'), 'Seis');
    rerender(<QuestionCard card={{ ...free, id: 'g' }} onAnswer={vi.fn()} />);
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('');
  });

  it('cannot confirm while the answer is on its way', () => {
    renderCard({ id: 'c', kind: 'confirm', action: 'create_draft', documentKind: 'BC', title: 'x' }, true);
    expect(button('Crear borrador').matches(':disabled')).toBe(true);
    expect(button('Ahora no').matches(':disabled')).toBe(true);
  });
});

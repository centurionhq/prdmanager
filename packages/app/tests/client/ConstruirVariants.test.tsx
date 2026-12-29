/** WO-966: the card that chooses among variants, and what the person reads of it afterwards. */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ConstruirCard, ConstruirMessage } from '@prdm/contracts';
import { QuestionCard } from '../../src/components/QuestionCard/QuestionCard.js';
import { answerText, readableMessages } from '../../src/routes/construir/card-reading.js';
import { Variants, variantsReady } from '../../src/routes/construir/Variants.js';

const [A, B, C] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'];
const CHOOSE = { id: 'c1', kind: 'confirm', action: 'choose_variant', title: 'Panel', variants: [{ designId: A, name: 'lista' }, { designId: B, name: 'acción' }, { designId: C, name: 'urgente' }] } satisfies ConstruirCard;
const BRIEFS = [{ name: 'lista', brief: 'Como lista.' }, { name: 'acción', brief: 'La acción arriba.' }];
const GENERATE = { id: 'c0', kind: 'confirm', action: 'generate_variants', title: 'Panel', designKind: 'dashboard', brief: 'Las atrasadas.', variants: BRIEFS } satisfies ConstruirCard;

describe('variants in the chat', () => {
  it('asks to confirm the generation, saying what sets each one apart', async () => {
    const onAnswer = vi.fn();
    render(<QuestionCard card={GENERATE} onAnswer={onAnswer} />);
    expect(screen.getByText(/Variante A, lista: Como lista\./)).toBeTruthy();
    expect(screen.getByText(/Variante B, acción/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Generar variantes' }));
    expect(onAnswer).toHaveBeenCalledWith({ cardId: 'c0', kind: 'confirm', confirmed: true });
    expect(answerText(GENERATE, { cardId: 'c0', kind: 'confirm', confirmed: true })).toBe('Sí, generá las variantes de «Panel».');
  });

  it('offers one button per variant and one to discard them', async () => {
    const onAnswer = vi.fn();
    render(<Variants card={CHOOSE} onAnswer={onAnswer} disabled={false} />);
    expect(screen.getByText('Cada una es una fila del lienzo. Las otras quedan en el historial.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Elegir C' }));
    await userEvent.click(screen.getByRole('button', { name: 'Elegir A' }));
    await userEvent.click(screen.getByRole('button', { name: 'Descartar' }));
    expect(onAnswer.mock.calls.map(([answer]) => [answer.confirmed, answer.variant])).toEqual([[true, C], [true, A], [false, undefined]]);
  });

  it('can do nothing while a turn runs', () => {
    render(<Variants card={CHOOSE} onAnswer={vi.fn()} disabled />);
    for (const name of ['Elegir A', 'Elegir B', 'Elegir C']) expect(screen.getByRole('button', { name })).toHaveProperty('disabled', true);
  });

  it('waits for every variant to be read and finished', () => {
    const designs = [{ id: A }, { id: B }, { id: C }];
    expect(variantsReady(CHOOSE, [], [])).toBe(false);
    expect(variantsReady(CHOOSE, [{ id: A }], [])).toBe(false);
    expect(variantsReady(CHOOSE, designs, [{ designId: B, status: 'queued' }])).toBe(false);
    expect(variantsReady(CHOOSE, designs, [{ designId: B, status: 'failed' }, { designId: 'other', status: 'queued' }])).toBe(true);
  });

  it('words the answers without ids, live and from a saved conversation', () => {
    expect(answerText(CHOOSE, { cardId: 'c1', kind: 'confirm', confirmed: true, variant: B })).toBe('Elegí la variante B.');
    expect(answerText(CHOOSE, { cardId: 'c1', kind: 'confirm', confirmed: false })).toBe('Descartá las variantes.');
    const message = (role: ConstruirMessage['role'], content: string, more: Partial<ConstruirMessage> = {}): ConstruirMessage => ({ id: content, role, content, toolCalls: null, toolCallId: null, toolName: null, toolOk: null, finishReason: null, createdAt: '2026-12-29T00:00:00Z', ...more });
    const read = readableMessages([
      message('assistant', '', { toolCalls: [{ id: 't1', name: 'propose_variants', argumentsJson: JSON.stringify({ title: 'Panel', designKind: 'dashboard', brief: 'Las atrasadas.', variants: BRIEFS }) }] }),
      message('tool', '{}', { toolCallId: 't1', toolName: 'propose_variants', toolOk: true }),
      message('user', `Confirmé: se encolaron las variantes ${A}, ${B}.`),
      message('user', `Confirmé: quedó la variante B en el diseño ${B}.`),
    ]);
    expect(read.filter((entry) => entry.role === 'user').map((entry) => entry.content)).toEqual(['Confirmé: se encolaron las variantes de «Panel».', 'Confirmé: quedó la variante B.']);
  });
});

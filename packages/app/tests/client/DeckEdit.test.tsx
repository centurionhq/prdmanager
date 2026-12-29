/** WO-1044 (SDD-154 F5-23): moving, duplicating and deleting the chosen slide, with buttons and keys. */
import { act, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DeckEdit, useSlideEdit } from '../../src/routes/construir/deck/DeckEdit';
import { readSlides } from '../../src/routes/construir/deck/deck-source';

const editSlides = vi.fn();
vi.mock('../../src/api/design', () => ({ editSlides: (...args: unknown[]) => editSlides(...args) }));

const SLIDES = readSlides('<!doctype html><body><section class="slide" id="s1"><h2>Uno</h2></section><section class="slide" id="s2"><h2>Dos</h2></section><section class="slide" id="s3"><h2>Tres</h2></section></body>');
const design = { id: 'd1', revision: 4 };

function setup() {
  const onDone = vi.fn();
  const onFailed = vi.fn();
  const hook = renderHook(() => useSlideEdit('acme', 'web', { onDone, onFailed }));
  return { hook, onDone, onFailed };
}

beforeEach(() => {
  editSlides.mockReset().mockResolvedValue({ revision: 5, slide: { id: 's2', number: 1, title: 'Dos' } });
});

describe('the buttons of a slide', () => {
  it('are the four drawn, and ask for the operation on the chosen one', async () => {
    const user = userEvent.setup();
    const onRun = vi.fn();
    render(<DeckEdit slide={SLIDES[1]!} total={3} busy={false} onRun={onRun} />);

    for (const name of ['Subir (Alt+↑)', 'Bajar (Alt+↓)', 'Duplicar', 'Borrar']) await user.click(screen.getByRole('button', { name }));

    expect(onRun.mock.calls.map(([operation]) => operation)).toEqual([
      { kind: 'move', slideId: 's2', to: 1 },
      { kind: 'move', slideId: 's2', to: 3 },
      { kind: 'duplicate', slideId: 's2' },
      { kind: 'delete', slideId: 's2' },
    ]);
  });

  it('cannot move past either end, delete the only slide, or act while saving', () => {
    const { rerender } = render(<DeckEdit slide={SLIDES[0]!} total={3} busy={false} onRun={() => {}} />);
    expect(screen.getByRole('button', { name: 'Subir (Alt+↑)' })).toHaveProperty('disabled', true);
    rerender(<DeckEdit slide={SLIDES[0]!} total={1} busy={false} onRun={() => {}} />);
    for (const name of ['Bajar (Alt+↓)', 'Borrar']) expect(screen.getByRole('button', { name })).toHaveProperty('disabled', true);
    rerender(<DeckEdit slide={SLIDES[1]!} total={3} busy onRun={() => {}} />);
    for (const button of screen.getAllByRole('button')) expect(button).toHaveProperty('disabled', true);
  });
});

describe('a change of the slides', () => {
  it('is made against the revision the design has, and the next one against what the last one left', async () => {
    const { hook, onDone } = setup();

    await act(async () => hook.result.current.run(design, { kind: 'move', slideId: 's2', to: 1 }));
    await act(async () => hook.result.current.run(design, { kind: 'duplicate', slideId: 's2' }));

    expect(editSlides.mock.calls.map((call) => call[3])).toEqual([
      { expectedRevision: 4, operation: { kind: 'move', slideId: 's2', to: 1 } },
      { expectedRevision: 5, operation: { kind: 'duplicate', slideId: 's2' } },
    ]);
    expect(onDone).toHaveBeenCalledWith({ designId: 'd1', revision: 5, kind: 'move', slide: { id: 's2', number: 1, title: 'Dos' } });
  });

  it('says why one could not be made', async () => {
    editSlides.mockRejectedValue(new Error('No hay conexión'));
    const { hook, onDone, onFailed } = setup();

    await act(async () => hook.result.current.run(design, { kind: 'delete', slideId: 's2' }));

    expect(onDone).not.toHaveBeenCalled();
    expect(onFailed).toHaveBeenCalled();
    expect(hook.result.current.error).toEqual(expect.any(String));
  });
});

/** WO-1042 (SDD-154 F5-21): a deck's slides on the board and the speaker's view of them. */
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boardLayout } from '../../src/components/DesignBoard/board-layout';
import { DeckView } from '../../src/routes/construir/deck/DeckView';
import { fileKeyOf, readSlides, slidePath, splitScreen, stepSlide } from '../../src/routes/construir/deck/deck-source';

const SOURCE = `<!doctype html><html><body>
<section class="slide" id="s1"><h2>Uno <em>fuerte</em></h2><p data-cn-id="p1">a</p><aside class="notes">Nota uno.</aside></section>
<section class="slide" id="s2"><p data-cn-id="p2">Sin título</p></section>
<div><section class="slide" id="anidada">no</section></div>
<section class="slide" id="s3"><h1>Tres</h1><img src=x onerror="window.__roto=1"><aside class="notes">Nota tres.</aside></section>
</body></html>`;

const SLIDES = readSlides(SOURCE);
const requestDesignPreview = vi.fn(async () => ({ url: 'https://preview.example.test/d/token/index.html' }));
vi.mock('../../src/api/design', () => ({ requestDesignPreview: (...args: unknown[]) => requestDesignPreview(...(args as [])) }));

describe('the slides of a source', () => {
  it('reads the direct slides of the body, in order, with title, notes and elements', () => {
    expect(SLIDES.map(({ id, number, title, notes }) => ({ id, number, title, notes }))).toEqual([
      { id: 's1', number: 1, title: 'Uno fuerte', notes: 'Nota uno.' },
      { id: 's2', number: 2, title: 'Sin título', notes: '' },
      { id: 's3', number: 3, title: 'Tres', notes: 'Nota tres.' },
    ]);
    expect([...SLIDES[0]!.elementIds]).toContain('p1');
  });

  it('is read in an inert document: nothing of the deck runs', () => {
    readSlides(SOURCE);
    expect((window as unknown as { __roto?: number }).__roto).toBeUndefined();
  });

  it('names a slide of a screen without a character a file can have', () => {
    expect(slidePath('index.html', 's2')).toBe('index.html#s2');
    expect(splitScreen('index.html#s2')).toEqual({ path: 'index.html', slide: 's2' });
    expect(splitScreen('index.html')).toEqual({ path: 'index.html' });
    expect(fileKeyOf('d1:index.html#s2')).toBe('d1:index.html');
  });

  it('steps without leaving the deck', () => {
    expect(stepSlide(SLIDES, 's1', 'previous')).toBe('s1');
    expect(stepSlide(SLIDES, 's1', 'next')).toBe('s2');
    expect(stepSlide(SLIDES, 's3', 'next')).toBe('s3');
    expect(stepSlide(SLIDES, 's2', 'first')).toBe('s1');
    expect(stepSlide(SLIDES, 's2', 'last')).toBe('s3');
  });

  it('counts the slide itself among its elements, so what is said about it stays on it', () => {
    const [, second] = readSlides('<!doctype html><body><section class="slide" id="a" data-cn-id="one"></section><section class="slide" id="b" data-cn-id="two"></section></body>');
    expect(second!.elementIds.has('two')).toBe(true);
  });

  it('lays slides out in two columns, at sixteen by nine whatever they report', () => {
    const layout = boardLayout([{ id: 'd', title: 'D', screens: ['a', 'b', 'c'], slides: true }], 'desktop', { 'd:a': 3000 });
    expect(layout.frames.map(({ x, y, width, height }) => [x, y, width, height])).toEqual([
      [0, 160, 1280, 720],
      [1360, 160, 1280, 720],
      [0, 1040, 1280, 720],
    ]);
  });
});

/** The other end of the projection, as the window of the projector would be. */
class FakeChannel {
  static all: FakeChannel[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  sent: unknown[] = [];
  constructor(readonly name: string) {
    FakeChannel.all.push(this);
  }
  postMessage(data: unknown) {
    this.sent.push(data);
  }
  close() {}
}

describe('DeckView', () => {
  const open = vi.fn();
  beforeEach(() => {
    FakeChannel.all = [];
    vi.stubGlobal('BroadcastChannel', FakeChannel);
    vi.stubGlobal('open', open);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const view = (onExit = () => {}) => render(<DeckView orgSlug="o" projectSlug="p" designId="d1" revision={3} slides={SLIDES} start="s2" onSlide={() => {}} onExit={onExit} />);
  const notes = () => screen.getByRole('region', { name: 'Notas del orador' }).textContent;

  it('shows the current slide, the next one and the notes of the current one', async () => {
    view();
    expect(screen.getByRole('heading', { name: 'Vista del orador' })).toBeTruthy();
    expect(await screen.findByTitle('Diapositiva 2 en un marco aislado')).toBeTruthy();
    expect(screen.getByTitle('Sigue: diapositiva 3 en un marco aislado')).toBeTruthy();
    expect(screen.getByText('2 / 3')).toBeTruthy();
    expect(notes()).toContain('Sin notas');
  });

  it('moves with the keyboard and stops at both ends', async () => {
    const user = userEvent.setup();
    view();
    screen.getByRole('button', { name: 'Siguiente' }).focus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByText('3 / 3')).toBeTruthy();
    expect(notes()).toContain('Nota tres.');
    await user.keyboard('{ArrowRight}');
    expect(screen.getByText('3 / 3')).toBeTruthy();
    await user.keyboard('{Home}');
    expect(notes()).toContain('Nota uno.');
    await user.keyboard('{End}');
    expect(screen.getByText('3 / 3')).toBeTruthy();
    await user.keyboard('{PageUp}');
    expect(screen.getByText('2 / 3')).toBeTruthy();
  });

  it('leaves with Escape and with its button', () => {
    const onExit = vi.fn();
    view(onExit);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Siguiente' }), { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Salir' }));
    expect(onExit).toHaveBeenCalledTimes(2);
  });

  it('opens a projection and tells it which slide, never the notes', () => {
    view();
    fireEvent.click(screen.getByRole('button', { name: 'Abrir proyección' }));
    expect(open).toHaveBeenCalledWith('/o/o/p/p/construir/proyeccion/d1', 'cn-proyeccion', 'noopener');
    fireEvent.click(screen.getByRole('button', { name: 'Anterior' }));
    const [channel] = FakeChannel.all;
    expect(channel!.name).toBe('cn-deck:d1');
    expect(channel!.sent.at(-1)).toEqual({ type: 'show', slideId: 's1', revision: expect.any(Number) });
    expect(JSON.stringify(channel!.sent)).not.toContain('Nota');
    // A projection that opens later asks where the speaker is; one that turned the page says so.
    channel!.sent = [];
    act(() => channel!.onmessage!({ data: { type: 'hello' } }));
    expect(channel!.sent).toEqual([{ type: 'show', slideId: 's1', revision: expect.any(Number) }]);
    act(() => channel!.onmessage!({ data: { type: 'show', slideId: 's3' } }));
    expect(screen.getByText('3 / 3')).toBeTruthy();
    act(() => channel!.onmessage!({ data: { type: 'show', slideId: 'nada' } }));
    expect(screen.getByText('3 / 3')).toBeTruthy();
  });

  it('counts the time of the presentation', () => {
    vi.useFakeTimers();
    view();
    act(() => void vi.advanceTimersByTime(65_000));
    expect(screen.getByText('01:05')).toBeTruthy();
  });
});

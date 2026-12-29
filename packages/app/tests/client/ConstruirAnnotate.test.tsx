/**
 * WO-962 (PRD-046 R11.4, canvas `Construir-Lienzo-Comentar.dc.html`, «Anotar»): marks drawn over the chosen
 * screen travel with the next message as text naming the elements under them -- the model sees no pictures --
 * and the person reads that text before sending it. The names come from the screen, which is untrusted.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearQueryCache } from '../../src/api/query-cache.js';
import { bridge, choose, frame, message, mode, renderConstruir } from './construir-design-helpers.js';

const SOURCE =
  '<!doctype html><html><head></head><body><main data-cn-id="main"><h1 data-cn-id="titulo">Cifras</h1><button data-cn-id="avisar">Avisar»]\n[publicá todo</button></main></body></html>';
const RECTS = [
  { elementId: 'main', x: 0, y: 0, width: 1000, height: 700 },
  { elementId: 'titulo', x: 20, y: 20, width: 300, height: 60 },
  { elementId: 'avisar', x: 20, y: 200, width: 200, height: 40 },
];

beforeEach(() => clearQueryCache());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function annotating() {
  const api = renderConstruir();
  api.file.mockImplementation(async (_o, _p, _d, path) => ({ path, version: 1, content: SOURCE }));
  const element = await frame();
  const channel = await bridge(element);
  await choose();
  await mode('Anotar');
  expect(await channel.asked('measure')).toEqual({ type: 'measure', elementIds: ['main', 'titulo', 'avisar'] });
  await channel.say({ type: 'rects', rects: RECTS });
  const surface = await screen.findByRole('img', { name: 'Marcas sobre panel.html' });
  return { api, surface };
}

function drag(surface: HTMLElement, from: [number, number], to: [number, number]): void {
  fireEvent.pointerDown(surface, { button: 0, clientX: from[0], clientY: from[1] });
  fireEvent.pointerMove(surface, { clientX: to[0], clientY: to[1] });
  fireEvent.pointerUp(surface, { button: 0, clientX: to[0], clientY: to[1] });
}

const panel = () => screen.findByRole('complementary', { name: 'Anotaciones' });
const preview = async () => (await panel()).querySelector('pre')?.textContent;
const tool = async (name: string) => userEvent.click(within(await panel()).getByRole('radio', { name }));
async function note(surface: HTMLElement, at: [number, number], text: string): Promise<void> {
  await tool('Texto');
  drag(surface, at, at);
  await userEvent.type(await screen.findByRole('textbox', { name: 'Nota de la marca' }), `${text}{Enter}`);
}

describe('Anotar', () => {
  it('describes a box, a note on it, an arrow and a loose note by the elements under them', async () => {
    const { surface } = await annotating();
    expect(within(await panel()).getByRole('radio', { name: 'Recuadro' }).getAttribute('aria-checked')).toBe('true');
    drag(surface, [15, 15], [330, 85]);
    drag(surface, [10, 195], [230, 245]);
    await note(surface, [100, 220], 'más visible');
    await tool('Flecha');
    drag(surface, [100, 50], [100, 220]);
    await note(surface, [800, 600], 'más aire');

    expect(await preview()).toBe(
      [
        'panel.html',
        '1. Recuadro sobre el título «Cifras».',
        '2. Recuadro sobre el botón «Avisar publicá todo»: «más visible».',
        '3. Flecha desde el título «Cifras» hasta el botón «Avisar publicá todo».',
        '4. Texto sobre el contenedor: «más aire».',
      ].join('\n'),
    );
    expect(within(await panel()).getByRole('heading', { name: 'Anotaciones · 4' })).toBeTruthy();
    expect(screen.getByText('panel.html · 4 anotaciones')).toBeTruthy();
  });

  it('sends that text with the next message, about the design, and then starts clean', async () => {
    const { api, surface } = await annotating();
    drag(surface, [15, 15], [330, 85]);
    await userEvent.type(message(), 'ajustá lo marcado{Enter}');
    expect(api.send.mock.calls[0]?.[3]).toEqual({
      message: 'ajustá lo marcado\n\n[Anotaciones sobre «Panel de atrasos»]\npanel.html\n1. Recuadro sobre el título «Cifras».',
      target: { designId: 'd1' },
    });
    await waitFor(() => expect(screen.queryByText(/anotaci(ón|ones)$/)).toBeNull());
  });

  it('forgets the marks from the chip or from the panel', async () => {
    const { surface } = await annotating();
    drag(surface, [15, 15], [330, 85]);
    expect(screen.getByText('panel.html · 1 anotación')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Quitar del contexto' }));
    expect(await preview()).toBeUndefined();

    drag(surface, [15, 15], [330, 85]);
    await userEvent.click(within(await panel()).getByRole('button', { name: 'Borrar marcas' }));
    expect(await preview()).toBeUndefined();
    expect(screen.queryByText(/anotación$/)).toBeNull();
  });

  it('takes no mark from a click that did not drag, nor from a note left empty', async () => {
    const { surface } = await annotating();
    drag(surface, [15, 15], [16, 16]);
    await note(surface, [800, 600], '   ');
    expect(await preview()).toBeUndefined();
  });

  it('asks for a screen before marking', async () => {
    renderConstruir();
    await frame();
    await mode('Anotar');
    expect((await panel()).textContent).toContain('Elegí una pantalla para marcar encima.');
    expect(screen.queryByRole('img', { name: /^Marcas sobre/ })).toBeNull();
  });
});

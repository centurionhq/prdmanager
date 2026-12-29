/**
 * WO-1176 and WO-1177 (SDD-163 B-10/B-11): the bar on the board, wired to the frame and to the real shapes of the
 * edit and lock routes. The frame's end of the bridge is played by the test.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DesignProject } from '@prdm/contracts';
import { ApiClientError } from '../../src/api/api-client-error.js';
import * as editApi from '../../src/api/design-edit.js';
import * as designApi from '../../src/api/design.js';
import { DesignTab, type BoardSelection } from '../../src/routes/construir/DesignTab.js';

vi.mock('../../src/api/design.js', async (original) => ({ ...(await original<object>()), getDesign: vi.fn(), getDesignFile: vi.fn(), requestDesignPreview: vi.fn(), stepDesign: vi.fn() }));
vi.mock('../../src/api/design-edit.js', () => ({ editDesign: vi.fn(), listDesignLocks: vi.fn(), lockDesignElement: vi.fn(), unlockDesignElement: vi.fn(), commentOnElement: vi.fn() }));

const DESIGN = { id: 'd1', title: 'Panel', revision: 3, createdAt: '2026-01-01T00:00:00.000Z', docId: null, sectionAnchor: null } as unknown as DesignProject;
const SOURCE = `<!doctype html><html><head><style>:root{--marca:#1f4fa0}</style></head><body>
<p data-cn-id="texto">Uno dos tres</p><button data-cn-id="boton">Avisar</button><img data-cn-id="foto" src="a.png" alt="Foto"><p data-cn-id="raro"><span class="x">Raro</span></p><ul data-cn-id="lista"><li data-cn-id="item">Punto</li></ul></body></html>`;

const api = { edit: vi.mocked(editApi.editDesign), locks: vi.mocked(editApi.listDesignLocks), lock: vi.mocked(editApi.lockDesignElement), unlock: vi.mocked(editApi.unlockDesignElement), comment: vi.mocked(editApi.commentOnElement) };

beforeEach(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduced-motion'), addEventListener: () => {}, removeEventListener: () => {} }));
  vi.mocked(designApi.getDesign).mockResolvedValue({ design: DESIGN, files: [{ path: 'index.html', version: 7 }, { path: 'detalle.html', version: 1 }] as never });
  vi.mocked(designApi.getDesignFile).mockImplementation(async (_o, _p, _d, path) => ({ path, version: 7, content: SOURCE }));
  vi.mocked(designApi.requestDesignPreview).mockResolvedValue({ url: 'https://preview.example.test/p/x' });
  api.edit.mockResolvedValue({ file: { version: 8 }, revision: 4 });
  api.locks.mockResolvedValue([]);
});
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

const onAsk = vi.fn();
function Tab() {
  const [selection, setSelection] = useState<BoardSelection | null>(null);
  return (
    <MemoryRouter>
      <DesignTab orgSlug="o" projectSlug="p" designs={[DESIGN]} jobs={[]} selection={selection} onSelection={setSelection} goTo={null} onGoTo={() => {}} openRequest={null} onChanged={() => {}} onAsk={onAsk} />
      <output data-testid="selection">{selection?.element?.elementId}</output>
    </MemoryRouter>
  );
}

const STYLES = { 'font-size': '16px', 'font-weight': '400' };

/** Plays the frame's end of the bridge for one screen of the board. */
async function connect(path: string) {
  const iframe = (await screen.findByTitle(`Vista previa aislada de «Panel» · ${path}`)) as HTMLIFrameElement;
  const post = vi.spyOn(iframe.contentWindow!, 'postMessage').mockImplementation(() => {});
  fireEvent.load(iframe);
  const [init, , transfer] = post.mock.calls[0] as unknown as [{ session: string }, string, MessagePort[]];
  const received: { type: string; [key: string]: unknown }[] = [];
  const port = transfer[0]!;
  port.onmessage = (event) => received.push(event.data);
  const say = (message: object) => act(async () => (port.postMessage({ ...message, session: init.session }), await new Promise((done) => setTimeout(done, 20))));
  await say({ type: 'ready' });
  return { iframe, received, say };
}

/** Renders the tab and picks `elementId` from inside its screen. */
async function pick(elementId: string) {
  render(<Tab />);
  const frame = await connect('index.html');
  const { received, say } = frame;
  await say({ type: 'select', elementId, tag: 'p', text: 'x' });
  await waitFor(() => expect(received).toContainEqual({ type: 'inspect', elementId }));
  await say({ type: 'inspected', elementId, tag: 'p', text: 'x', styles: STYLES, attributes: {}, ancestors: [] });
  await say({ type: 'rects', rects: [{ elementId, x: 10, y: 100, width: 50, height: 20 }] });
  // jsdom lays nothing out: every element is at the origin with no size, which still counts as on the canvas.
  return frame;
}

/** A save the test answers when it wants to. */
function heldSave() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  api.edit.mockReturnValue(
    new Promise((done, fail) => {
      resolve = () => done({ file: { version: 8 }, revision: 4 } as never);
      reject = fail;
    }),
  );
  return { resolve: () => act(async () => resolve()), reject: (error: unknown) => act(async () => reject(error)) };
}

const toolbar = (name: string) => screen.findByRole('toolbar', { name: `Editar: ${name}` });
const button = (name: string) => screen.getByRole('button', { name });
const operations = () => api.edit.mock.calls.at(-1)![3].operations;

describe('the bar on the board', () => {
  it('offers the controls of the kind of element, and no text control on an image', async () => {
    await pick('foto');
    const bar = await toolbar('Imagen');
    expect(within(bar).getByRole('button', { name: 'Reemplazar imagen' })).toBeTruthy();
    expect(within(bar).queryByRole('button', { name: 'Negrita' })).toBeNull();
  });

  it('formats the whole element without a range: previewed at once, then saved against the version read', async () => {
    const { received } = await pick('texto');
    await toolbar('Texto');
    await userEvent.click(button('Negrita'));
    expect(received).toContainEqual({ type: 'preview', elementId: 'texto', styles: { 'font-weight': '700' } });
    await waitFor(() => expect(api.edit).toHaveBeenCalledWith('o', 'p', 'd1', { path: 'index.html', expectedVersion: 7, operations: [{ kind: 'set-style', id: 'texto', styles: { 'font-weight': '700' } }] }));
  });

  it('formats a selected range as stretches built from the source', async () => {
    const { say } = await pick('texto');
    await toolbar('Texto');
    await say({ type: 'range', elementId: 'texto', start: 4, end: 7, marks: { bold: false, italic: false, underline: false, color: null }, rich: true });
    await userEvent.click(button('Negrita'));
    await waitFor(() => expect(api.edit).toHaveBeenCalled());
    expect(operations()).toEqual([{ kind: 'set-rich-text', id: 'texto', runs: [{ text: 'Uno ' }, { text: 'dos', bold: true }, { text: ' tres' }] }]);
  });

  it('ignores a range beyond the text, and one of another element', async () => {
    const { say } = await pick('texto');
    await toolbar('Texto');
    const marks = { bold: false, italic: false, underline: false, color: null };
    await say({ type: 'range', elementId: 'texto', start: 4, end: 900, marks, rich: true });
    await say({ type: 'range', elementId: 'boton', start: 0, end: 2, marks, rich: true });
    await say({ type: 'shortcut', elementId: 'boton', shortcut: 'bold' });
    expect(api.edit).not.toHaveBeenCalled();
    await userEvent.click(button('Negrita'));
    await waitFor(() => expect(operations()[0]!.kind).toBe('set-style'));
  });

  it('turns a paragraph into a title and offers the colors of the design first', async () => {
    await pick('texto');
    await toolbar('Texto');
    await userEvent.click(button('Color del texto'));
    expect(screen.getAllByRole('menuitemradio')[0]!.textContent).toBe('--marca');
    await userEvent.keyboard('{Escape}');
    await userEvent.click(button('Estilo y tamaño del texto'));
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Título 2' }));
    await waitFor(() => expect(operations()).toEqual([{ kind: 'set-block', id: 'texto', block: 'h2' }]));
  });

  it('links only to screens of the design', async () => {
    await pick('texto');
    await toolbar('Texto');
    await userEvent.click(button('Enlace'));
    await userEvent.click(button('Enlazar'));
    await waitFor(() => expect(operations()).toEqual([{ kind: 'set-rich-text', id: 'texto', runs: [{ text: 'Uno dos tres', href: 'detalle.html' }] }]));
  });

  it('takes the preview back and says so when the screen moved on', async () => {
    api.edit.mockRejectedValue(new ApiClientError(409, 'conflict', 'moved'));
    const { received } = await pick('texto');
    await toolbar('Texto');
    await userEvent.click(button('Negrita'));
    expect((await screen.findByText(/La pantalla cambió mientras tanto/)).closest('[role=alert]')).toBeTruthy();
    await waitFor(() => expect(received).toContainEqual({ type: 'revert', elementId: 'texto' }));
  });

  it('locks: it is announced, the frame is told and only unlocking and commenting are left', async () => {
    api.lock.mockImplementation(async (_o, _p, _d, target) => {
      api.locks.mockResolvedValue([{ ...target, lockedBy: 'u', lockedByName: 'Ana', lockedAt: '2026-01-01' }]);
      return {} as never;
    });
    const { received } = await pick('texto');
    await toolbar('Texto');
    await userEvent.click(button('Bloquear elemento'));
    const bar = await toolbar('Elemento bloqueado');
    expect(within(bar).getAllByRole('button').map((node) => node.getAttribute('aria-label'))).toEqual(['Desbloquear elemento', 'Comentar']);
    expect(screen.getByText(/Elemento bloqueado: ni a mano/)).toBeTruthy();
    expect(screen.getByText('Texto bloqueado')).toBeTruthy();
    await waitFor(() => expect(received).toContainEqual({ type: 'locked', elementIds: ['texto'] }));

    api.unlock.mockImplementation(async () => void api.locks.mockResolvedValue([]));
    await userEvent.click(button('Desbloquear elemento'));
    expect(await toolbar('Texto')).toBeTruthy();
    expect(api.unlock).toHaveBeenCalledWith('o', 'p', 'd1', { path: 'index.html', elementId: 'texto' });
  });

  it('comments on the element and takes the person to the chat with it still picked', async () => {
    api.comment.mockResolvedValue();
    await pick('boton');
    await toolbar('Botón');
    await userEvent.click(button('Comentar'));
    await userEvent.type(screen.getByLabelText('Comentario'), 'Más grande');
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Comentar' }));
    expect(api.comment).toHaveBeenCalledWith('o', 'p', 'd1', { path: 'index.html', elementId: 'boton', body: 'Más grande' });
    await userEvent.click(button('Pedir en el chat'));
    expect(onAsk).toHaveBeenCalled();
    expect(screen.getByTestId('selection').textContent).toBe('boton');
  });

  it('says why a stretch cannot be formatted where there is other structure', async () => {
    const { say } = await pick('raro');
    await toolbar('Texto');
    await say({ type: 'range', elementId: 'raro', start: 0, end: 2, marks: { bold: false, italic: false, underline: false, color: null }, rich: false });
    await userEvent.click(button('Negrita'));
    await waitFor(() => expect(operations()[0]!.kind).toBe('set-style'));
    await waitFor(() => expect(screen.getByText(/el formato se aplica a todo el elemento/)).toBeTruthy());
  });

  const refused = new ApiClientError(409, 'conflict', 'moved');

  it('takes back and reports a refused save after another element was picked', async () => {
    const { received, say } = await pick('texto');
    await toolbar('Texto');
    const save = heldSave();
    await userEvent.click(button('Negrita'));
    await say({ type: 'select', elementId: 'boton', tag: 'button', text: 'x' });
    await save.reject(refused);
    await waitFor(() => expect(received).toContainEqual({ type: 'revert', elementId: 'texto' }));
    expect((await screen.findByText(/La pantalla cambió mientras tanto/)).closest('[role=alert]')!.textContent).toContain('index.html');
  });

  it('takes back a refused save in the screen it was made on, after another screen was picked', async () => {
    const first = await pick('texto');
    await toolbar('Texto');
    const save = heldSave();
    await userEvent.click(button('Negrita'));
    await userEvent.click(screen.getByRole('button', { name: 'Elegir la pantalla detalle.html de «Panel»' }));
    const second = await connect('detalle.html');
    await save.reject(refused);
    await waitFor(() => expect(first.received).toContainEqual({ type: 'revert', elementId: 'texto' }));
    expect(second.received.filter((message) => message.type === 'revert')).toEqual([]);
    expect((await screen.findByText(/La pantalla cambió mientras tanto/)).closest('[role=alert]')).toBeTruthy();
  });

  it('does not undo or redo from the keyboard while a save is in flight', async () => {
    vi.mocked(designApi.stepDesign).mockResolvedValue({ revision: 5 } as never);
    await pick('texto');
    await toolbar('Texto');
    const save = heldSave();
    await userEvent.click(button('Negrita'));
    fireEvent.keyDown(button('Negrita'), { key: 'z', ctrlKey: true });
    fireEvent.keyDown(button('Negrita'), { key: 'y', ctrlKey: true });
    expect(designApi.stepDesign).not.toHaveBeenCalled();
    await save.resolve();
    fireEvent.keyDown(screen.getByRole('application'), { key: 'z', ctrlKey: true });
    await waitFor(() => expect(designApi.stepDesign).toHaveBeenCalledTimes(1));
  });

  it('keeps a newer pick when the list it was turned from finishes saving', async () => {
    const { say } = await pick('item');
    await toolbar('Texto');
    const save = heldSave();
    await userEvent.click(button('Lista'));
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Sin lista' }));
    await waitFor(() => expect(api.edit).toHaveBeenCalled());
    await say({ type: 'select', elementId: 'boton', tag: 'button', text: 'x' });
    await save.resolve();
    expect(screen.getByTestId('selection').textContent).toBe('boton');
  });

  it('keeps the list picked after turning it back when nothing else was picked', async () => {
    await pick('item');
    await toolbar('Texto');
    await userEvent.click(button('Lista'));
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Sin lista' }));
    await waitFor(() => expect(screen.getByTestId('selection').textContent).toBe('lista'));
  });

  it('saves a shortcut told by the screen only when that screen has the keyboard', async () => {
    const { iframe, say } = await pick('texto');
    await toolbar('Texto');
    await say({ type: 'shortcut', elementId: 'texto', shortcut: 'bold' });
    expect(api.edit).not.toHaveBeenCalled();
    iframe.focus();
    await say({ type: 'shortcut', elementId: 'texto', shortcut: 'bold' });
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
  });
});

describe('the picked element is gone after a change (WO-1153)', () => {
  it('says so and lets go of it, keeping the screen', async () => {
    const { say } = await pick('texto');
    await toolbar('Texto');
    vi.mocked(designApi.getDesignFile).mockImplementation(async (_o, _p, _d, path) => ({ path, version: 8, content: '<p data-cn-id="otro">Otro</p>' }));
    await userEvent.click(button('Negrita'));
    expect(await screen.findByText('El elemento que habías elegido ya no está en index.html.')).toBeTruthy();
    expect(screen.getByTestId('selection').textContent).toBe('');
    expect(screen.queryByRole('toolbar', { name: /^Editar:/ })).toBeNull();
    await say({ type: 'ready' });
  });
});

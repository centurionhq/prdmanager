/**
 * WO-960 (PRD-046 R11, canvas `Construir-Lienzo-Comentar.dc.html`): the mode bar over the board, and in
 * «Comentar» a numbered pin on each commented element and the panel with every comment of every screen. What a
 * comment says is data written by a person: it is only ever shown as text.
 */
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DesignComment } from '@prdm/contracts';
import * as comments from '../../src/api/design-comments.js';
import { clearQueryCache } from '../../src/api/query-cache.js';
import { AT, bridge, frame, mode, renderConstruir } from './construir-design-helpers.js';

const comment = (id: string, over: Partial<DesignComment> = {}): DesignComment => ({
  id,
  path: 'panel.html',
  anchor: { type: 'element', elementId: 'cn-2' },
  anchorState: 'current',
  body: `Comentario ${id}`,
  status: 'open',
  authorId: 'u1',
  authorName: 'Ana Ríos',
  createdAt: AT,
  resolvedAt: null,
  resolvedBy: null,
  ...over,
});

const THREE = [
  comment('k1', { body: 'El título <img src=x onerror=alert(1)>' }),
  comment('k2', { anchorState: 'moved', authorName: 'Juan Paz', createdAt: '2026-12-28T11:00:00Z', anchor: { type: 'element', elementId: 'cn-7' } }),
  comment('k3', { anchorState: 'lost', path: 'aviso.html', createdAt: '2026-12-28T12:00:00Z', anchor: { type: 'element', elementId: 'cn-9' } }),
];

function withComments(list: DesignComment[] = THREE) {
  return {
    list: vi.spyOn(comments, 'listDesignComments').mockImplementation(async () => list.map((item) => ({ ...item }))),
    resolve: vi.spyOn(comments, 'resolveDesignComment').mockImplementation(async (_o, _p, _d, id) => {
      const found = list.findIndex((item) => item.id === id);
      list[found] = { ...list[found]!, status: 'resolved', resolvedAt: AT };
    }),
  };
}

const panel = () => screen.findByRole('complementary', { name: 'Comentarios' });

beforeEach(() => clearQueryCache());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('the mode bar over the board', () => {
  it('offers Seleccionar, Editar, Comentar and Anotar, with Seleccionar pressed', async () => {
    withComments();
    renderConstruir();
    await frame();
    const bar = screen.getByRole('group', { name: 'Modo' });
    expect(within(bar).getAllByRole('button').map((button) => [button.textContent, button.getAttribute('aria-pressed')])).toEqual([
      ['Seleccionar', 'true'],
      ['Editar', 'false'],
      ['Comentar', 'false'],
      ['Anotar', 'false'],
    ]);
    expect(screen.queryByRole('complementary', { name: 'Comentarios' })).toBeNull();
  });
});

describe('Comentar', () => {
  it('lists the comments of every screen with their author and where their anchor stands, as plain text', async () => {
    withComments();
    renderConstruir();
    await frame();
    await mode('Comentar');
    const list = await panel();
    expect(within(list).getByRole('heading', { name: 'Comentarios · 3' })).toBeTruthy();
    const items = await within(list).findAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual([
      expect.stringContaining('1 · Ana RíosVigenteEl título <img src=x onerror=alert(1)>'),
      expect.stringContaining('2 · Juan PazMovido'),
      expect.stringContaining('3 · Ana RíosPerdido: ya no está'),
    ]);
    expect(list.querySelector('img')).toBeNull();
    expect(within(items[2]!).getByRole('button', { name: 'Ir a aviso.html' })).toBeTruthy();
  });

  it('takes the board to the screen of a comment', async () => {
    withComments();
    renderConstruir();
    await frame();
    await mode('Comentar');
    await userEvent.click(await within(await panel()).findByRole('button', { name: 'Ir a aviso.html' }));
    expect(await screen.findByText('aviso.html · activa (Esc)')).toBeTruthy();
  });

  it('puts a numbered pin where the bridge says each commented element is, none for a lost one', async () => {
    withComments();
    renderConstruir();
    const element = await frame();
    const channel = await bridge(element);
    await mode('Comentar');
    expect(await channel.asked('measure')).toEqual({ type: 'measure', elementIds: ['cn-2', 'cn-7'] });
    await channel.say({ type: 'rects', rects: [{ elementId: 'cn-2', x: 40, y: 30, width: 200, height: 20 }, { elementId: 'cn-7', x: 10, y: 300, width: 100, height: 40 }] });
    const pin = await screen.findByRole('img', { name: 'Comentario 1' });
    expect([pin.style.left, pin.style.top]).toEqual(['240px', '30px']);
    expect(screen.getByRole('img', { name: 'Comentario 2' }).textContent).toBe('2');
    expect(screen.queryByRole('img', { name: 'Comentario 3' })).toBeNull();

    await mode('Seleccionar');
    expect(screen.queryByRole('img', { name: 'Comentario 1' })).toBeNull();
    expect(screen.queryByRole('complementary', { name: 'Comentarios' })).toBeNull();
  });

  it('resolves a comment, which stays listed as resolved and loses its pin and its count', async () => {
    const api = withComments();
    renderConstruir();
    await frame();
    await mode('Comentar');
    const list = await panel();
    await userEvent.click((await within(list).findAllByRole('button', { name: 'Resolver' }))[0]!);
    expect(api.resolve).toHaveBeenCalledWith('acme', 'web', 'd1', 'k1');
    expect(await within(list).findByRole('heading', { name: 'Comentarios · 2' })).toBeTruthy();
    expect(within(list).getByText('Resuelto')).toBeTruthy();
    expect(within(list).getAllByRole('button', { name: 'Resolver' })).toHaveLength(2);
  });

  it('says why the comments could not be read, and reads them again', async () => {
    const api = withComments();
    api.list.mockRejectedValueOnce(new Error('sin red'));
    renderConstruir();
    await frame();
    await mode('Comentar');
    const list = await panel();
    expect((await within(list).findByRole('alert')).textContent).toContain('No pudimos cargar los comentarios');
    await userEvent.click(within(list).getByRole('button', { name: 'Volver a cargar' }));
    expect(await within(list).findAllByRole('listitem')).toHaveLength(3);
  });

  it('closes the panel and opens it again from its mode, staying in the mode', async () => {
    withComments();
    renderConstruir();
    await frame();
    await mode('Comentar');
    await userEvent.click(within(await panel()).getByRole('button', { name: 'Cerrar' }));
    await waitFor(() => expect(screen.queryByRole('complementary', { name: 'Comentarios' })).toBeNull());
    await mode('Comentar');
    expect(await panel()).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Comentar', pressed: true })).toBeTruthy();
  });
});

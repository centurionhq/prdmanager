/**
 * WO-1107 (SDD-156, canvas `Construir-Vivo-Boceto`): the sketch is asked for in the chat, drawn on the canvas
 * and travels as an attached SVG that only a written description explains. Real route table; the API is faked.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import * as client from '../../src/api/client.js';
import * as construir from '../../src/api/construir.js';
import { clearQueryCache } from '../../src/api/query-cache.js';
import { routes } from '../../src/router';
// Construir loads on demand (WO-1248): in the module cache before the first test, so its wait is not the import's.
import '../../src/routes/Construir.js';
import { makeOrgSummary, makeProjectOverview } from './fixtures.js';

const AT = '2026-12-28T10:00:00Z';

function renderConstruir() {
  clearQueryCache();
  vi.spyOn(client, 'listOrganizations').mockResolvedValue([makeOrgSummary({ role: 'member' })]);
  vi.spyOn(client, 'getProjectsOverview').mockResolvedValue([makeProjectOverview({ myRole: 'admin' })]);
  vi.spyOn(client, 'getSession').mockResolvedValue({ user: { id: 'u1', email: 'me@example.test', name: 'Ana Ríos' } });
  vi.spyOn(client, 'getProfile').mockResolvedValue({ handle: null, workProfile: 'negocio', locale: null });
  vi.spyOn(construir, 'getConstruirConversation').mockResolvedValue({
    conversation: { id: 'conv-1', title: 'Tablero', documentId: null, docId: null, createdAt: AT, updatedAt: AT },
    messages: [],
    plan: null,
    card: null,
  });
  vi.spyOn(construir, 'sendConstruirMessage').mockImplementation(async (_o, _p, _c, _i, onEvent) => {
    onEvent({ type: 'design_sketch' });
    onEvent({ type: 'done', finishReason: 'stop' });
  });
  render(<RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/o/acme/p/web/construir?conversacion=conv-1'] })} />);
}

const askToDraw = async () => {
  await userEvent.type(await screen.findByRole('textbox', { name: 'Mensaje' }), 'Te lo dibujo.{Enter}');
  return screen.findByRole('img', { name: 'Boceto' });
};

describe('the sketch in Construir', () => {
  it('has no button of its own: the surface opens when the chat asks for it', async () => {
    renderConstruir();
    await screen.findByRole('textbox', { name: 'Mensaje' });
    expect(screen.queryByRole('button', { name: 'Boceto' })).toBeNull();
    expect(screen.queryByRole('img', { name: 'Boceto' })).toBeNull();

    const surface = await askToDraw();
    for (const type of ['pointerdown', 'pointerup']) fireEvent(surface, new MouseEvent(type, { bubbles: true, clientX: 9, clientY: 9, button: 0 }));
    await userEvent.click(screen.getByRole('button', { name: 'Adjuntar al mensaje' }));

    expect(screen.queryByRole('img', { name: 'Boceto' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Quitar boceto' })).toBeTruthy();
    expect(screen.getByText('Falta la descripción: sin ella no sé qué hay en el boceto.')).toBeTruthy();
    expect(screen.getByPlaceholderText('Describí el boceto')).toBeTruthy();
  });

  it('is closed with Escape without attaching anything', async () => {
    renderConstruir();
    await askToDraw();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('img', { name: 'Boceto' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Quitar boceto' })).toBeNull();
  });
});

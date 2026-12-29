/**
 * WO-963 (PRD-046 R12.2, canvas `Construir-Lienzo-Editar.dc.html`, «version_anterior» and «comparar»): a version
 * is compared with the current one as two frames side by side, and a version being looked at is restored or left
 * from a card in the chat. The person asks for either in the chat too.
 */
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConstruirEvent } from '@prdm/contracts';
import { clearQueryCache } from '../../src/api/query-cache.js';
import { choose, frame, message, mode, renderConstruir } from './construir-design-helpers.js';

beforeEach(() => clearQueryCache());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const compared = (version: number) => screen.findByTitle(`Vista previa aislada de «Panel de atrasos · comparando versión 1 y 2» · panel.html · versión ${version}`);
const versions = async () => userEvent.click(await screen.findByRole('button', { name: 'Versiones' }));
const card = () => screen.findByRole('form', { name: 'Estás viendo la versión 1' });

async function asked(event: ConstruirEvent) {
  const api = renderConstruir();
  api.send.mockImplementationOnce(async (_o, _p, _c, _i, onEvent) => {
    onEvent(event);
    onEvent({ type: 'done', finishReason: 'stop' });
  });
  await frame();
  await userEvent.type(message(), 'compará{Enter}');
  return api;
}

describe('comparing two versions', () => {
  it('puts the version and the current one side by side, read only, until the person leaves', async () => {
    const api = renderConstruir();
    await frame();
    await choose();
    await versions();
    await userEvent.click(await screen.findByRole('button', { name: 'Comparar versión 1' }));
    expect((await compared(1)).getAttribute('src')).toBe('https://preview.example.test/panel.html?r=1');
    expect((await compared(2)).getAttribute('src')).toBe('https://preview.example.test/panel.html?r=2');
    expect(document.querySelectorAll('iframe')).toHaveLength(2);
    expect(screen.getByText('Panel de atrasos · comparando versión 1 y 2')).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Modo' })).toBeTruthy();
    expect(api.restore).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Salir de comparar' }));
    expect(await frame('aviso.html')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Salir de comparar' })).toBeNull();
  });

  it('is left by choosing a mode, which is about the screens of the board', async () => {
    await asked({ type: 'design_version', designId: 'd1', path: 'panel.html', revision: 1, compare: true });
    await compared(1);
    await mode('Comentar');
    expect(await frame('aviso.html')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Salir de comparar' })).toBeNull();
  });

  it('is shown when the person asks for it in the chat', async () => {
    await asked({ type: 'design_version', designId: 'd1', path: 'panel.html', revision: 1, compare: true });
    expect(await compared(1)).toBeTruthy();
    expect(await compared(2)).toBeTruthy();
  });
});

describe('looking at an earlier version', () => {
  it('asks in the chat whether to restore it, and restores it only on the click', async () => {
    const api = await asked({ type: 'design_version', designId: 'd1', path: 'panel.html', revision: 1, compare: false });
    const form = await card();
    expect(form.textContent).toContain('Restaurarla crea una versión nueva; no se pierde ninguna.');
    expect(api.restore).not.toHaveBeenCalled();
    await userEvent.click(within(form).getByRole('button', { name: 'Restaurar' }));
    await waitFor(() => expect(api.restore).toHaveBeenCalledWith('acme', 'web', 'd1', 1, 2));
    await waitFor(() => expect(screen.queryByRole('form', { name: 'Estás viendo la versión 1' })).toBeNull());
  });

  it('goes back to the current one from the card', async () => {
    const api = await asked({ type: 'design_version', designId: 'd1', path: 'panel.html', revision: 1, compare: false });
    await userEvent.click(within(await card()).getByRole('button', { name: 'Volver a la actual' }));
    await waitFor(() => expect(screen.queryByRole('form', { name: 'Estás viendo la versión 1' })).toBeNull());
    expect(api.restore).not.toHaveBeenCalled();
  });
});

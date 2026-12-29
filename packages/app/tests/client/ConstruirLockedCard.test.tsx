/**
 * SDD-163, state 19 of `Construir-Lienzo-Edicion*.dc.html`: when the agent could not change the element because a
 * person locked it, the chat says so with a card, and only the person's click there unlocks it.
 */
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as edit from '../../src/api/design-edit.js';
import * as design from '../../src/api/design.js';
import { clearQueryCache } from '../../src/api/query-cache.js';
import { AT, frame, message, renderConstruir } from './construir-design-helpers.js';

const SOURCE = '<!doctype html><html><head></head><body><main data-cn-id="main"><div data-cn-id="caja"><button data-cn-id="avisar">Avisar</button></div></main></body></html>';

beforeEach(() => clearQueryCache());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** A turn about the button that the lock of the box around it stopped. */
async function refused(code = 'element_locked', target = 'avisar', locked = 'caja') {
  const api = renderConstruir();
  api.file.mockImplementation(async (_o, _p, _d, path) => ({ path, version: 1, content: SOURCE }));
  const locks = {
    list: vi.spyOn(edit, 'listDesignLocks').mockResolvedValue([{ path: 'panel.html', elementId: locked, lockedBy: 'u1', lockedByName: 'Ana', lockedAt: AT }]),
    unlock: vi.spyOn(edit, 'unlockDesignElement').mockResolvedValue(),
  };
  api.send.mockImplementationOnce(async (_o, _p, _c, _i, onEvent) => {
    const toolCall = { id: 't1', name: 'edit_design_element', argumentsJson: '{}' };
    onEvent({ type: 'message_start' });
    onEvent({ type: 'tool_call', toolCall });
    onEvent({ type: 'design_progress', designId: 'd1', status: 'working', screens: ['panel.html'], elementId: target });
    onEvent({ type: 'tool_result', toolCall, ok: false, resultJson: JSON.stringify({ error: { code, message: 'x' } }) });
    onEvent({ type: 'design_progress', designId: 'd1', status: 'failed', screens: ['panel.html'], elementId: target });
    onEvent({ type: 'done', finishReason: 'stop' });
  });
  await frame();
  await userEvent.type(message(), 'más grande{Enter}');
  return { api, locks };
}

describe('the card of a locked element', () => {
  it('says nobody changes it until it is unlocked, and unlocks the lock that covers it on the click', async () => {
    const { locks } = await refused();
    expect(await screen.findByText('Elemento bloqueado')).toBeTruthy();
    expect(screen.getByText('Ni yo ni la edición a mano lo cambiamos hasta que lo desbloquees vos.')).toBeTruthy();
    expect(locks.unlock).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Desbloquear' }));
    await waitFor(() => expect(locks.unlock).toHaveBeenCalledWith('acme', 'web', 'd1', { path: 'panel.html', elementId: 'caja' }));
    expect(await screen.findByText('Ya está desbloqueado. Tu pedido sigue acá.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeTruthy();
    expect(screen.queryByText('Elemento bloqueado')).toBeNull();
  });

  it('keeps the card and says why when it could not be unlocked', async () => {
    const { locks } = await refused();
    locks.unlock.mockRejectedValueOnce(new Error('sin red'));
    await userEvent.click(await screen.findByRole('button', { name: 'Desbloquear' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Desbloquear' })).toBeTruthy();
  });

  it('does not say it unlocked anything when the lock is on something inside what was being changed', async () => {
    const { locks } = await refused('element_locked', 'caja', 'avisar');
    await userEvent.click(await screen.findByRole('button', { name: 'Desbloquear' }));
    expect((await screen.findByRole('alert')).textContent).toContain('El candado está en un elemento de adentro');
    expect(locks.unlock).not.toHaveBeenCalled();
    expect(screen.queryByText('Ya está desbloqueado. Tu pedido sigue acá.')).toBeNull();
  });

  it('is not shown for any other refusal', async () => {
    await refused('version_conflict');
    expect(await screen.findByText('No apliqué el cambio')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Desbloquear' })).toBeNull();
  });
});

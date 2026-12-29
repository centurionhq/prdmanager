/** WO-1019 (SDD-153, canvas `Construir-Sistema-Historial.dc.html`): versions and going back. */
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError } from '../../src/api/api-client-error.js';
import { detail, fakeApi, renderSystems } from './system-harness.js';

afterEach(() => vi.restoreAllMocks());

const HISTORY = { kind: 'history', id: 'own' } as const;

describe('SystemHistory', () => {
  it('says who made each version and goes back by writing a new one', async () => {
    const api = fakeApi();
    renderSystems(undefined, HISTORY);
    const versions = within(await screen.findByRole('list', { name: 'Versiones' })).getAllByRole('listitem');
    expect(versions[0]!.textContent).toContain('Vos');
    expect(versions[0]!.textContent).toContain('Ver');
    expect(versions[1]!.textContent).toContain('Otra persona');
    await userEvent.click(screen.getByRole('button', { name: 'Restaurar la versión 1' }));
    expect(api.undo).toHaveBeenCalledWith('acme', 'web', 'own', 2, 1);
    await userEvent.click(screen.getByRole('button', { name: 'Deshacer último cambio' }));
    expect(api.undo).toHaveBeenLastCalledWith('acme', 'web', 'own', 2, undefined);
  });

  it('opens the current version, and offers neither approving nor going back to the catalog', async () => {
    fakeApi();
    renderSystems(undefined, HISTORY);
    await userEvent.click(await screen.findByRole('button', { name: 'Ver la versión 2' }));
    expect(await screen.findByRole('button', { name: 'Historial' })).toBeTruthy();
    for (const name of [/Aprobar/, /Catálogo/, 'Exportar', 'Duplicar como borrador']) expect(screen.queryByRole('button', { name })).toBeNull();
  });

  it('shows the newer version someone saved meanwhile', async () => {
    const api = fakeApi();
    api.get.mockResolvedValue(detail({ version: 3 }));
    renderSystems(undefined, { ...HISTORY, newer: 3 });
    expect(await screen.findByRole('button', { name: 'Ver v3' })).toBeTruthy();
  });

  it('says why going back was refused', async () => {
    const api = fakeApi();
    api.undo.mockRejectedValue(new ApiClientError(409, 'unknown', 'the design system is at version 3: read it again'));
    renderSystems(undefined, HISTORY);
    await userEvent.click(await screen.findByRole('button', { name: 'Deshacer último cambio' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Hay una versión más nueva. No se pisó nada.');
  });
});

/** WO-1020 (SDD-153): what the thread offers after something was done: the file, and taking it as default. */
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError } from '../../src/api/api-client-error.js';
import { ADMIN, fakeApi, renderSystems } from './system-harness.js';

afterEach(() => vi.restoreAllMocks());

const card = () => screen.getByRole('form');
const EXPORT = { kind: 'export', id: 'centurion', format: 'css' } as const;
const EXPORTED = { kind: 'exported', id: 'centurion', name: 'Centurion', version: 4 } as const;
const OFFER = { kind: 'offer-default', id: 'own', name: 'Portal' } as const;

describe('SystemActions', () => {
  it('shows the export as text, and copies and downloads it', async () => {
    const api = fakeApi();
    const user = userEvent.setup();
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    renderSystems(ADMIN, EXPORT, EXPORTED);
    expect((await screen.findByRole('region', { name: 'Archivo exportado' })).textContent).toBe(':root {}');
    expect(screen.getByRole('form', { name: 'Centurion v4 · exportado' })).toBeTruthy();
    await user.click(within(card()).getByRole('button', { name: 'Copiar' }));
    expect(await navigator.clipboard.readText()).toBe(':root {}');
    await user.click(within(card()).getByRole('button', { name: 'Descargar' }));
    expect(clicked).toHaveBeenCalled();
    expect(within(card()).queryByRole('button', { name: 'Cerrar' })).toBeNull();
    await user.click(screen.getByRole('button', { name: '.zip' }));
    expect(within(card()).queryByRole('button', { name: 'Copiar' })).toBeNull();
  });

  it('takes an approved system as the default, or leaves it', async () => {
    const api = fakeApi();
    renderSystems(ADMIN, undefined, OFFER);
    await userEvent.click(within(await screen.findByRole('form', { name: '¿Fijarlo por defecto?' })).getByRole('button', { name: 'Fijar por defecto' }));
    expect(api.activate).toHaveBeenCalledWith('acme', 'web', 'own');
    expect(await screen.findByText('«Portal» es el sistema por defecto')).toBeTruthy();
  });

  it('shows the refusal of fixing a default in its card', async () => {
    const api = fakeApi();
    api.activate.mockRejectedValue(new ApiClientError(403, 'forbidden', 'forbidden'));
    renderSystems(ADMIN, undefined, OFFER);
    await userEvent.click(await screen.findByRole('button', { name: 'Fijar por defecto' }));
    expect((await within(card()).findByRole('alert')).textContent).toBe('No tenés permiso para hacerlo.');
  });
});

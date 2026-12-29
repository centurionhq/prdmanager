/** WO-1019 (SDD-153, canvas `Construir-Sistema-Historial.dc.html`): versions, going back and approving. */
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError } from '../../src/api/api-client-error.js';
import { detail, EDITOR, fakeApi, renderSystems } from './system-harness.js';

afterEach(() => vi.restoreAllMocks());

const HISTORY = { kind: 'history', id: 'own' } as const;
const card = () => screen.getByRole('form');

describe('SystemHistory', () => {
  it('says who made each version and goes back by writing a new one', async () => {
    const api = fakeApi();
    renderSystems(undefined, HISTORY);
    const versions = within(await screen.findByRole('list', { name: 'Versiones' })).getAllByRole('listitem');
    expect(versions[0]!.textContent).toContain('Vos');
    expect(versions[0]!.textContent).toContain('Actual');
    expect(versions[1]!.textContent).toContain('Otra persona');
    await userEvent.click(screen.getByRole('button', { name: 'Restaurar la versión 1' }));
    expect(api.undo).toHaveBeenCalledWith('acme', 'web', 'own', 2, 1);
    await userEvent.click(screen.getByRole('button', { name: 'Deshacer último cambio' }));
    expect(api.undo).toHaveBeenLastCalledWith('acme', 'web', 'own', 2, undefined);
  });

  it('approves only after the card is confirmed, with the warnings in it, and offers to make it the default', async () => {
    const api = fakeApi();
    renderSystems(undefined, HISTORY);
    await userEvent.click(await screen.findByRole('button', { name: 'Aprobar v2' }));
    expect(api.approve).not.toHaveBeenCalled();
    expect(card().textContent).toContain('«warning»');
    await userEvent.click(within(card()).getByRole('button', { name: 'Aprobar' }));
    expect(api.approve).toHaveBeenCalledWith('acme', 'web', 'own', 2);
    expect(await screen.findByRole('form', { name: '¿Fijarlo por defecto?' })).toBeTruthy();
    expect(screen.getByText('Aprobado: Portal v2')).toBeTruthy();
    await userEvent.click(within(card()).getByRole('button', { name: 'Fijar por defecto' }));
    expect(api.activate).toHaveBeenCalledWith('acme', 'web', 'own');
  });

  it('does not let whoever is not an admin approve', async () => {
    const api = fakeApi();
    renderSystems(EDITOR, HISTORY);
    await userEvent.click(await screen.findByRole('button', { name: 'Aprobar v2' }));
    expect(screen.getByRole('form', { name: 'No podés aprobar' })).toBeTruthy();
    expect((within(card()).getByRole('button', { name: 'Aprobar' }) as HTMLButtonElement).disabled).toBe(true);
    expect(api.approve).not.toHaveBeenCalled();
  });

  it('approves nothing when someone saved a newer version meanwhile, and shows it', async () => {
    const api = fakeApi();
    api.approve.mockRejectedValue(new ApiClientError(409, 'unknown', 'the design system is at version 3: read it again'));
    renderSystems(undefined, HISTORY);
    await userEvent.click(await screen.findByRole('button', { name: 'Aprobar v2' }));
    api.get.mockResolvedValue(detail({ version: 3 }));
    await userEvent.click(within(card()).getByRole('button', { name: 'Aprobar' }));
    expect(await screen.findByText(/No se aprobó/)).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Ver v3' })).toBeTruthy();
  });
});

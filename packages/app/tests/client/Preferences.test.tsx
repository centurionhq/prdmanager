/**
 * WO-1050 (SDD-154, canvas `Construir-Catalogo-Memoria.dc.html`): the saved preferences beside the
 * conversation; «Borrar» brings the question to the chat, and only its button deletes.
 */
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as construir from '../../src/api/construir.js';
import { ApiClientError } from '../../src/api/api-client-error.js';
import { Preferences } from '../../src/routes/construir/Preferences.js';

const ONE = { id: '00000000-0000-4000-8000-000000000001', text: 'Usar tablas densas.', createdByName: 'Ana Ríos', createdAt: new Date().toISOString() };

afterEach(() => vi.restoreAllMocks());

const show = (onForget = vi.fn(), version = 0) => render(<Preferences orgSlug="acme" projectSlug="web" version={version} onForget={onForget} />);

describe('Preferences (WO-1050)', () => {
  it('lists what is remembered, who saved it, and asks the chat to delete one', async () => {
    const list = vi.spyOn(construir, 'listConstruirPreferences').mockResolvedValue({ preferences: [ONE] });
    const onForget = vi.fn();
    show(onForget);
    const item = await screen.findByRole('listitem');
    expect(within(item).getByText('Usar tablas densas.')).toBeTruthy();
    expect(item.textContent).toContain('Ana Ríos · hace instantes');
    expect(screen.getByText('Lo que el agente recuerda, con la prioridad más baja.')).toBeTruthy();
    await userEvent.click(within(item).getByRole('button', { name: 'Borrar' }));
    expect(onForget).toHaveBeenCalledWith(ONE);
    expect(list).toHaveBeenCalledWith('acme', 'web');
  });

  it('says there is nothing yet, and reads again when something changed', async () => {
    const list = vi.spyOn(construir, 'listConstruirPreferences').mockResolvedValueOnce({ preferences: [] }).mockResolvedValueOnce({ preferences: [ONE] });
    const view = show();
    expect(await screen.findByText('Todavía no hay preferencias')).toBeTruthy();
    view.rerender(<Preferences orgSlug="acme" projectSlug="web" version={1} onForget={vi.fn()} />);
    expect(await screen.findByRole('listitem')).toBeTruthy();
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('offers to try again when they cannot be read', async () => {
    vi.spyOn(construir, 'listConstruirPreferences').mockRejectedValueOnce(new ApiClientError(500, 'unknown', 'boom')).mockResolvedValueOnce({ preferences: [ONE] });
    show();
    await userEvent.click(await screen.findByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(screen.getByRole('listitem')).toBeTruthy());
  });
});

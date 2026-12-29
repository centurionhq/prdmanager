/** WO-1015 (SDD-153, canvas `Construir-Sistema.dc.html`): the catalog of design systems. */
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError } from '../../src/api/api-client-error.js';
import { EDITOR, fakeApi, renderSystems, VIEWER } from './system-harness.js';

afterEach(() => vi.restoreAllMocks());

const row = (name: RegExp) => within(screen.getByRole('list', { name: 'Design systems' })).getByRole('button', { name });
const rows = () => within(screen.getByRole('list', { name: 'Design systems' })).getAllByRole('button');

describe('SystemCatalog', () => {
  it('lists each system with its state, marks the default and shows its sample isolated', async () => {
    fakeApi();
    renderSystems();
    const frame = await screen.findByTitle('Vista previa aislada de «Centurion»');
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    expect(frame.getAttribute('src')).toBe('https://preview.example.test/s/token');
    expect(row(/Centurion/).textContent).toContain('por defecto');
    expect(row(/Centurion/).textContent).toContain('Aprobado');
    expect(row(/Portal/).textContent).toContain('Borrador');
    expect(screen.queryByRole('button', { name: 'Fijar por defecto' })).toBeNull();
  });

  it('filters by name and category, and says when nothing matches', async () => {
    fakeApi();
    renderSystems();
    await userEvent.click(await screen.findByRole('button', { name: 'Marketing' }));
    expect(rows()).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Todos' }));
    expect(rows()).toHaveLength(2);
    await userEvent.type(screen.getByRole('searchbox', { name: 'Buscar design system' }), 'corporativo');
    expect(screen.getByText('Sin resultados')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Limpiar búsqueda' }));
    expect(rows()).toHaveLength(2);
  });

  it('offers to try again when the catalog does not load', async () => {
    const api = fakeApi();
    api.list.mockRejectedValueOnce(new ApiClientError(500, 'unknown', 'boom'));
    renderSystems();
    expect(await screen.findByText('No se pudo cargar el catálogo')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: /Reintentar/ }));
    expect(await screen.findByRole('list', { name: 'Design systems' })).toBeTruthy();
  });

  it("keeps a project system's default to the admin, and nothing is added without edit permission", async () => {
    fakeApi();
    renderSystems(EDITOR);
    await userEvent.click(within(await screen.findByRole('list', { name: 'Design systems' })).getByRole('button', { name: /Portal/ }));
    expect((screen.getByRole('button', { name: 'Fijar por defecto' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Fijar un sistema del proyecto pide rol de administrador.')).toBeTruthy();
  });

  it('only shows to whoever cannot edit', async () => {
    fakeApi();
    renderSystems(VIEWER);
    await screen.findByRole('list', { name: 'Design systems' });
    expect(screen.queryByRole('group', { name: 'Sumar un sistema' })).toBeNull();
  });
});

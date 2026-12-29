/** WO-1015 (SDD-153, canvas `Construir-Sistema.dc.html`): the catalog of design systems. */
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError } from '../../src/api/api-client-error.js';
import { fakeApi, renderSystems } from './system-harness.js';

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

  it('has no button that acts on a system: that is asked in the conversation', async () => {
    fakeApi();
    renderSystems();
    await userEvent.click(within(await screen.findByRole('list', { name: 'Design systems' })).getByRole('button', { name: /Portal/ }));
    for (const name of ['Abrir', 'Fijar por defecto', 'Exportar', 'Crear borrador', 'Desde archivos', 'Importar .zip']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
  });
});

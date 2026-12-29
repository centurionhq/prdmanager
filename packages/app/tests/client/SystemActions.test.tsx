/** WO-1020 (SDD-153): creating, fixing, exporting and importing a system, each with its card and its errors. */
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError } from '../../src/api/api-client-error.js';
import { fakeApi, renderSystems } from './system-harness.js';

afterEach(() => vi.restoreAllMocks());

const card = () => screen.getByRole('form');
const press = (name: string) => userEvent.click(within(card()).getByRole('button', { name }));
const add = async (name: string) => userEvent.click(await screen.findByRole('button', { name }));

describe('SystemActions', () => {
  it('creates nothing until the card is confirmed, then opens the draft', async () => {
    const api = fakeApi();
    renderSystems();
    await add('Crear borrador');
    expect(screen.getByText('Todavía no hay sistema nuevo')).toBeTruthy();
    expect(api.create).not.toHaveBeenCalled();
    await userEvent.type(within(card()).getByRole('textbox', { name: 'Nombre' }), 'Nuevo');
    await press('Crear borrador');
    expect(api.create).toHaveBeenCalledWith('acme', 'web', { name: 'Nuevo', from: 'centurion' });
    expect(await screen.findByText('Creé el borrador «Nuevo»')).toBeTruthy();
    expect(api.get).toHaveBeenCalledWith('acme', 'web', 'new');
  });

  it('asks to export the chosen system in the conversation', async () => {
    const api = fakeApi();
    renderSystems();
    await userEvent.click(within(await screen.findByRole('list', { name: 'Design systems' })).getByRole('button', { name: /Portal/ }));
    await userEvent.click(within(screen.getByRole('region', { name: 'Sistema elegido: Portal' })).getByRole('button', { name: 'Exportar' }));
    expect(screen.getByRole('form', { name: 'Portal v2 · exportado' })).toBeTruthy();
  });

  it('shows the refusal of fixing a default in its card', async () => {
    const api = fakeApi();
    api.list.mockResolvedValue({ systems: [{ id: 'clean', name: 'Clean', category: '', theme: '', swatches: [], source: 'shipped', status: 'approved', version: 1 }], categories: [], activeId: null });
    api.activate.mockRejectedValue(new ApiClientError(403, 'forbidden', 'forbidden'));
    renderSystems();
    await userEvent.click(await screen.findByRole('button', { name: 'Fijar por defecto' }));
    await press('Fijar por defecto');
    expect((await within(card()).findByRole('alert')).textContent).toBe('No tenés permiso para hacerlo.');
  });

  it('creates from files and lists what was left out', async () => {
    const api = fakeApi();
    renderSystems();
    await add('Desde archivos');
    await userEvent.type(within(card()).getByRole('textbox', { name: 'Nombre' }), 'Portal');
    await userEvent.upload(within(card()).getByLabelText(/^Archivos/), new File([':root{--a:#000}'], 'tokens.css', { type: 'text/css' }));
    await press('Crear borrador');
    expect(api.files).toHaveBeenCalledWith('acme', 'web', { name: 'Portal', files: [{ name: 'tokens.css', content: ':root{--a:#000}' }] });
    expect(await screen.findByText(/1 valor ignorado: --hero/)).toBeTruthy();
  });

  it('imports an archive as a draft, under the name asked for', async () => {
    const api = fakeApi();
    renderSystems();
    await add('Importar .zip');
    await userEvent.upload(within(card()).getByLabelText('Archivo .zip'), new File(['PK'], 'portal.zip', { type: 'application/zip' }));
    await userEvent.type(within(card()).getByRole('textbox', { name: 'Nombre (opcional)' }), 'Otro');
    await press('Importar');
    expect(api.import).toHaveBeenCalledWith('acme', 'web', 'UEs=');
    expect(api.change).toHaveBeenCalledWith('acme', 'web', 'new', 1, { name: 'Otro' });
    expect(await screen.findByText('Importé el borrador «Otro»')).toBeTruthy();
  });

  it('imports nothing from a hostile archive and lists the reason', async () => {
    const api = fakeApi();
    api.import.mockRejectedValue(new ApiClientError(400, 'unknown', 'the archive has a file that is not part of a design system'));
    renderSystems();
    await add('Importar .zip');
    await userEvent.upload(within(card()).getByLabelText('Archivo .zip'), new File(['PK'], 'mal.zip', { type: 'application/zip' }));
    await press('Importar');
    expect(await screen.findByText('No se importó nada')).toBeTruthy();
    expect(screen.getByText('Trae un archivo que no está en el formato.')).toBeTruthy();
    expect(screen.queryByRole('form')).toBeNull();
  });

  it('shows the export as text, and copies and downloads it', async () => {
    const api = fakeApi();
    const user = userEvent.setup();
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    renderSystems();
    await user.click(within(await screen.findByRole('region', { name: 'Sistema elegido: Centurion' })).getByRole('button', { name: 'Exportar' }));
    expect((await screen.findByRole('region', { name: 'Archivo exportado' })).textContent).toBe(':root {}');
    await user.click(within(card()).getByRole('button', { name: 'Copiar' }));
    expect(await navigator.clipboard.readText()).toBe(':root {}');
    await user.click(within(card()).getByRole('button', { name: 'Descargar' }));
    expect(clicked).toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '.zip' }));
    expect(within(card()).queryByRole('button', { name: 'Copiar' })).toBeNull();
    expect(api.export).toHaveBeenCalledWith('acme', 'web', 'centurion', 'css');
  });
});

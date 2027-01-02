import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as client from '../../src/api/client.js';
import { prepareLocale } from '../../src/lib/account-locale.js';
import { getLocale } from '../../src/i18n/index.js';
import { AjustesPerfil } from '../../src/routes/AjustesPerfil.js';

function renderAjustesPerfil() {
  const router = createMemoryRouter([{ path: '/perfil', element: <AjustesPerfil /> }], { initialEntries: ['/perfil'] });
  render(<RouterProvider router={router} />);
}

describe('AjustesPerfil (WO-432)', () => {
  afterEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it('shows a set-once form when the caller has no handle yet', async () => {
    vi.spyOn(client, 'getSession').mockResolvedValue({ user: { id: 'u1', email: 'tano@example.com', name: 'Tano' } });
    vi.spyOn(client, 'getProfile').mockResolvedValue({ handle: null, workProfile: null, locale: null });

    renderAjustesPerfil();

    expect(await screen.findByLabelText('Tu handle')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Guardar cambios' })).toBeTruthy();
  });

  it('shows the handle read-only once it is already set, with no form', async () => {
    vi.spyOn(client, 'getSession').mockResolvedValue({ user: { id: 'u1', email: 'tano@example.com', name: 'Tano' } });
    vi.spyOn(client, 'getProfile').mockResolvedValue({ handle: 'tano', workProfile: null, locale: null });

    renderAjustesPerfil();

    expect(await screen.findByText(/dev:tano$/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Guardar cambios' })).toBeNull();
  });

  it('sets the handle and then displays it read-only', async () => {
    vi.spyOn(client, 'getSession').mockResolvedValue({ user: { id: 'u1', email: 'tano@example.com', name: 'Tano' } });
    vi.spyOn(client, 'getProfile').mockResolvedValue({ handle: null, workProfile: null, locale: null });
    const setHandle = vi.spyOn(client, 'setProfileHandle').mockResolvedValue({ handle: 'tano' });

    renderAjustesPerfil();

    const input = await screen.findByLabelText('Tu handle');
    await userEvent.type(input, 'tano');
    await userEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));

    await waitFor(() => expect(setHandle).toHaveBeenCalledWith({ handle: 'tano' }));
    expect(await screen.findByText(/dev:tano$/)).toBeTruthy();
  });

  it('surfaces a server error (e.g. handle already taken) without crashing', async () => {
    vi.spyOn(client, 'getSession').mockResolvedValue({ user: { id: 'u1', email: 'tano@example.com', name: 'Tano' } });
    vi.spyOn(client, 'getProfile').mockResolvedValue({ handle: null, workProfile: null, locale: null });
    vi.spyOn(client, 'setProfileHandle').mockRejectedValue(new client.ApiClientError(409, 'conflict', 'handle "tano" is not available'));

    renderAjustesPerfil();

    const input = await screen.findByLabelText('Tu handle');
    await userEvent.type(input, 'tano');
    await userEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));

    expect(await screen.findByText('El handle «tano» no está disponible.')).toBeTruthy();
  });

  it('muestra el nombre como dato de solo lectura, en la tarjeta marcada «Solo lectura»', async () => {
    vi.spyOn(client, 'getSession').mockResolvedValue({ user: { id: 'u1', email: 'tano@example.com', name: 'Tano' } });
    vi.spyOn(client, 'getProfile').mockResolvedValue({ handle: null, workProfile: null, locale: null });

    renderAjustesPerfil();

    const nombre = await screen.findByRole('group', { name: 'Nombre y apellido' });
    expect(within(nombre).getByText('Tano')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Tus datos' })).getByText('Solo lectura')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Nombre y apellido' })).toBeNull();
  });

  it('warns that changing the language reloads the screen (WO-1409)', () => {
    vi.spyOn(client, 'getSession').mockResolvedValue(null);
    vi.spyOn(client, 'getProfile').mockResolvedValue({ handle: null, workProfile: null, locale: null });

    renderAjustesPerfil();

    expect(screen.getByText(/la pantalla se recarga/)).toBeTruthy();
  });

  it('saves the chosen language in the account and applies it (WO-1383)', async () => {
    vi.spyOn(client, 'getSession').mockResolvedValue({ user: { id: 'u1', email: 'tano@example.com', name: 'Tano' } });
    vi.spyOn(client, 'getProfile').mockResolvedValue({ handle: null, workProfile: null, locale: null });
    const save = vi.spyOn(client, 'setLocale').mockResolvedValue({ locale: 'zh' });

    renderAjustesPerfil();
    await userEvent.click(within(await screen.findByRole('group', { name: 'Idioma' })).getByRole('button', { name: '中文' }));

    expect(save).toHaveBeenCalledWith({ locale: 'zh' });
    await waitFor(() => expect(getLocale()).toBe('zh'));
  });

  it('keeps the old language and shows the error when saving it fails (WO-1383)', async () => {
    vi.spyOn(client, 'getSession').mockResolvedValue({ user: { id: 'u1', email: 'tano@example.com', name: 'Tano' } });
    vi.spyOn(client, 'getProfile').mockResolvedValue({ handle: null, workProfile: null, locale: null });
    vi.spyOn(client, 'setLocale').mockRejectedValue(new client.ApiClientError(500, 'unknown', 'boom'));

    renderAjustesPerfil();
    await userEvent.click(within(await screen.findByRole('group', { name: 'Idioma' })).getByRole('button', { name: 'English' }));

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(getLocale()).toBe('es');
    expect(screen.getByRole('button', { name: 'Español' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('waits for the account language on a first load, also when an old server sends none (WO-1383)', async () => {
    vi.spyOn(client, 'getSession').mockResolvedValue({ user: { id: 'u1', email: 'tano@example.com', name: 'Tano' } });
    const profile = vi.spyOn(client, 'getProfile').mockResolvedValue({ handle: null, workProfile: null, locale: 'zh' });
    await prepareLocale();
    expect(getLocale()).toBe('zh');

    window.localStorage.clear();
    profile.mockResolvedValue({ handle: null, workProfile: null } as never);
    await prepareLocale();
    expect(getLocale()).toBe('en'); // jsdom's browser language
  });

  it('starts in the cached language and leaves a newer account language for the next load (WO-1383)', async () => {
    window.localStorage.setItem('prdm.locale', 'zh');
    vi.spyOn(client, 'getSession').mockResolvedValue({ user: { id: 'u1', email: 'tano@example.com', name: 'Tano' } });
    vi.spyOn(client, 'getProfile').mockResolvedValue({ handle: null, workProfile: null, locale: 'es' });

    await prepareLocale();
    expect(getLocale()).toBe('zh');

    await waitFor(() => expect(window.localStorage.getItem('prdm.locale')).toBe('es'));
    expect(getLocale()).toBe('zh');
  });

  it('does not read the profile of a signed-out visitor at boot (WO-1383)', async () => {
    vi.spyOn(client, 'getSession').mockResolvedValue(null);
    const profile = vi.spyOn(client, 'getProfile');
    await prepareLocale();
    expect(profile).not.toHaveBeenCalled();
  });
});

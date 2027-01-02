// PRD-056 (WO-1409): the language can be changed on the screens that have no user menu, and switching does not lose
// where the person was (the app remounts on a language change).
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as client from '../../src/api/client.js';
import { LocaleProvider, setLocale } from '../../src/i18n/index.js';
import { InviteAccept } from '../../src/routes/InviteAccept.js';
import { Login } from '../../src/routes/Login.js';
import { NotFound } from '../../src/routes/NotFound.js';
import { ResetPassword } from '../../src/routes/ResetPassword.js';
import { RootRedirect } from '../../src/routes/RootRedirect.js';

function renderAt(path: string, entry: string, element: React.ReactElement): void {
  const router = createMemoryRouter([{ path, element }], { initialEntries: [entry] });
  render(
    <LocaleProvider>
      <RouterProvider router={router} />
    </LocaleProvider>,
  );
}

async function switchToEnglish(): Promise<void> {
  const group = await screen.findByRole('group', { name: 'Idioma de la app' });
  await userEvent.click(within(group).getByRole('button', { name: 'English' }));
}

describe('language on the screens without a user menu', () => {
  afterEach(() => {
    setLocale('es');
    window.localStorage.clear();
    window.location.hash = '';
    vi.restoreAllMocks();
  });

  it('keeps the authenticator step of the sign-in', async () => {
    vi.spyOn(client, 'signInWithPassword').mockResolvedValue({ twoFactorRedirect: true } as never);
    vi.spyOn(client, 'getSession').mockResolvedValue(null);
    renderAt('/login', '/login', <Login />);
    await userEvent.type(screen.getByLabelText('Email'), 'a@example.test');
    await userEvent.type(screen.getByLabelText('Contraseña'), 'correct-horse-battery-staple');
    await userEvent.click(screen.getByRole('button', { name: 'Entrar' }));
    await screen.findByLabelText('Código');

    await switchToEnglish();

    expect(await screen.findByLabelText('Code')).toBeTruthy();
  });

  it('keeps what was typed in the access request', async () => {
    vi.spyOn(client, 'getSession').mockResolvedValue(null);
    renderAt('/login', '/login?next=%2Fo%2Facme', <Login />);
    await userEvent.click(screen.getByRole('button', { name: 'Pedir acceso a acme' }));
    await userEvent.type(screen.getByLabelText('Email'), 'a@example.test');

    await switchToEnglish();

    expect((await screen.findByLabelText<HTMLInputElement>('Email')).value).toBe('a@example.test');
    expect(screen.getByRole('button', { name: 'Send request' })).toBeTruthy();
  });

  it('keeps the confirmation of a used reset token', async () => {
    vi.spyOn(client, 'getSession').mockResolvedValue(null);
    vi.spyOn(client, 'completePasswordReset').mockResolvedValue({ status: true } as never);
    renderAt('/reset-password', '/reset-password?token=tok123', <ResetPassword />);
    await userEvent.type(screen.getByLabelText('Contraseña nueva'), 'correct-horse-battery');
    await userEvent.type(screen.getByLabelText('Confirmar contraseña'), 'correct-horse-battery');
    await userEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    await screen.findByRole('heading', { name: 'Contraseña actualizada' });

    await switchToEnglish();

    expect(await screen.findByRole('heading', { name: 'Password updated' })).toBeTruthy();
  });

  it('keeps the invitation secret and the typed name', async () => {
    vi.spyOn(client, 'getSession').mockResolvedValue(null);
    window.location.hash = '#s=shh';
    renderAt('/invite/:id', '/invite/inv1', <InviteAccept />);
    await userEvent.type(await screen.findByLabelText('Nombre'), 'Ana');

    await switchToEnglish();

    expect((await screen.findByLabelText<HTMLInputElement>('Name')).value).toBe('Ana');
  });

  it('saves the choice in the account of a signed-in person', async () => {
    vi.spyOn(client, 'getSession').mockResolvedValue({ user: { id: 'u1', email: 'a@example.test', name: 'A' } });
    vi.spyOn(client, 'listOrganizations').mockResolvedValue([]);
    const save = vi.spyOn(client, 'setLocale').mockResolvedValue(undefined as never);
    renderAt('/', '/', <RootRedirect />);

    await switchToEnglish();

    expect(await screen.findByRole('group', { name: 'App language' })).toBeTruthy();
    expect(save).toHaveBeenCalledWith({ locale: 'en' });
  });

  it('offers it on a load error and still switches when the server does not answer', async () => {
    vi.spyOn(client, 'getSession').mockRejectedValue(new Error('down'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    renderAt('/', '/', <RootRedirect />);

    await switchToEnglish();

    expect(await screen.findByRole('group', { name: 'App language' })).toBeTruthy();
  });

  it('offers it on an address that does not exist', async () => {
    vi.spyOn(client, 'getSession').mockResolvedValue(null);
    renderAt('*', '/nada', <NotFound />);

    await switchToEnglish();

    expect(await screen.findByRole('group', { name: 'App language' })).toBeTruthy();
    expect(window.localStorage.getItem('prdm.locale-choice')).toBe('en');
  });
});

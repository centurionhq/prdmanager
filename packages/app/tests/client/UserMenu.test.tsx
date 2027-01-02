import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as client from '../../src/api/client.js';
import { AppShell } from '../../src/components/shell/AppShell.js';
import { getLocale } from '../../src/i18n/index.js';

const DATA = { orgSlug: 'acme', projectSlug: 'web', orgName: 'Acme', projectName: 'Web', personName: 'Ana Ríos', personRole: 'Editor', driftErrorCount: 0 };

function renderShell() {
  const router = createMemoryRouter(
    [
      { path: '/o/:orgSlug/p/:projectSlug', element: <AppShell data={DATA}>pantalla</AppShell> },
      { path: '/login', element: <p>ingreso</p> },
    ],
    { initialEntries: ['/o/acme/p/web'] },
  );
  render(<RouterProvider router={router} />);
}

describe('UserMenu in the project shell (WO-1402)', () => {
  afterEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it('opens from the person in the sidebar and changes the language in the account', async () => {
    const save = vi.spyOn(client, 'setLocale').mockResolvedValue({ locale: 'en' });
    renderShell();

    await userEvent.click(screen.getByRole('button', { name: /Ana Ríos/ }));
    expect(screen.getByRole('link', { name: /Perfil/ }).getAttribute('href')).toContain('/o/acme/ajustes/perfil');
    await userEvent.click(screen.getByRole('button', { name: 'English' }));

    await waitFor(() => expect(getLocale()).toBe('en'));
    expect(save).toHaveBeenCalledWith({ locale: 'en' });
  });

  it('signs out', async () => {
    const out = vi.spyOn(client, 'signOut').mockResolvedValue(undefined);
    renderShell();

    await userEvent.click(screen.getByRole('button', { name: /Ana Ríos/ }));
    await userEvent.click(screen.getByRole('button', { name: /Cerrar sesión/ }));

    expect(out).toHaveBeenCalled();
    expect(await screen.findByText('ingreso')).toBeTruthy();
  });

  it('closes with Escape and gives the focus back', async () => {
    renderShell();
    const trigger = screen.getByRole('button', { name: /Ana Ríos/ });

    await userEvent.click(trigger);
    await userEvent.keyboard('{Escape}');

    expect(screen.queryByRole('group', { name: 'Idioma' })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('is also inside «Más» on a phone, one tap from the language', async () => {
    renderShell();

    await userEvent.click(screen.getByRole('button', { name: 'Más' }));

    const more = screen.getByRole('list', { name: 'Más destinos' });
    expect(within(more).getByRole('button', { name: '中文' })).toBeTruthy();
    expect(within(more).getByRole('button', { name: /Cerrar sesión/ })).toBeTruthy();
  });
});

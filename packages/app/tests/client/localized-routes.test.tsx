import { act, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as client from '../../src/api/client.js';
import { clearQueryCache } from '../../src/api/query-cache.js';
import { LocaleProvider, setLocale } from '../../src/i18n/index.js';
import { routes } from '../../src/router';
import { makeOrgSummary, makeProjectOverview } from './fixtures.js';

/** SDD-186 (WO-1390): both spellings of a route work and end on the one of the current language. */
describe('localized routes', () => {
  beforeEach(() => {
    clearQueryCache();
    vi.restoreAllMocks();
    vi.spyOn(client, 'listOrganizations').mockResolvedValue([makeOrgSummary()]);
    vi.spyOn(client, 'getProjectsOverview').mockResolvedValue([makeProjectOverview()]);
    vi.spyOn(client, 'getSession').mockResolvedValue(null);
    vi.spyOn(client, 'getProfile').mockResolvedValue({ handle: null, workProfile: null, locale: null });
  });

  function mount(path: string) {
    const router = createMemoryRouter(routes, { initialEntries: [path] });
    render(
      <LocaleProvider>
        <RouterProvider router={router} />
      </LocaleProvider>,
    );
    const url = () => `${router.state.location.pathname}${router.state.location.search}${router.state.location.hash}`;
    return { router, url };
  }

  const currentLinks = () => screen.getAllByRole('link').filter((link) => link.getAttribute('aria-current') === 'page');

  it.each([
    ['en', '/o/acme/p/web/ajustes/general?a=1#b', '/o/acme/p/web/settings/general?a=1#b'],
    ['es', '/o/acme/p/web/settings/general?a=1#b', '/o/acme/p/web/ajustes/general?a=1#b'],
    ['en', '/o/acme/p/web/settings', '/o/acme/p/web/settings/general'],
    ['es', '/o/acme/p/web/settings', '/o/acme/p/web/ajustes/general'],
    ['en', '/o/acme/p/web/graph', '/o/acme/p/web/tree'],
    ['en', '/o/acme/p/web/ajustes/perfil', '/o/acme/settings/profile?proyecto=web'],
  ] as const)('in %s, %s ends on %s', async (locale, from, to) => {
    setLocale(locale);
    const { url } = mount(from);

    await waitFor(() => expect(url()).toBe(to));
  });

  it('follows a language switch on the same screen and keeps the navigation marked', async () => {
    const { url } = mount('/o/acme/p/web/ajustes/general');
    await screen.findByRole('group', { name: 'Este proyecto' });
    expect(currentLinks()).toContain(screen.getByRole('link', { name: 'General' }));
    expect(currentLinks().map((link) => link.textContent)).toContain('Ajustes');

    act(() => setLocale('en'));

    await waitFor(() => expect(url()).toBe('/o/acme/p/web/settings/general'));
    const main = await screen.findByRole('navigation', { name: 'Main navigation' });
    await waitFor(() => expect(within(main.closest('aside')!).getByRole('link', { name: 'Settings' }).getAttribute('aria-current')).toBe('page'));
    expect(currentLinks()).toContain(screen.getByRole('link', { name: 'General' }));
  });
});

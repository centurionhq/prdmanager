import { cleanup, render, screen, within } from '@testing-library/react';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { can, ORG_ROLES, PROJECT_ROLES, type PermissionAction } from '@prdm/contracts';
import * as client from '../../src/api/client.js';
import { AjustesCuentaLayout } from '../../src/routes/AjustesCuentaLayout.js';
import { AjustesLayout } from '../../src/routes/AjustesLayout.js';
import type { ProjectShellContext } from '../../src/routes/ProjectShell.js';
import { makeOrgSummary, makeProjectOverview, makeProjectShellContext } from './fixtures.js';

/**
 * SDD-089 §D6 (WO-698) decides every project destination from `can(subject, …)`. The three actions
 * involved (`manage_members`, `manage_ci_tokens`, `manage_project_settings`) are admin-only in today's
 * matrix, so no *real* subject holds exactly one of them — the only way to pin which action each
 * destination is wired to is to answer that one predicate ourselves, leaving every other export of
 * `@prdm/contracts` (schemas, `PROJECT_ROLES`, …) as it really is. `afterEach` puts the real `can` back.
 */
vi.mock('@prdm/contracts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@prdm/contracts')>();
  return { ...actual, can: vi.fn(actual.can) };
});

afterEach(async () => {
  const actual = await vi.importActual<typeof import('@prdm/contracts')>('@prdm/contracts');
  vi.mocked(can).mockImplementation(actual.can);
});

function renderLayout(initialPath: string, context: ProjectShellContext = makeProjectShellContext('owner')) {
  const router = createMemoryRouter(
    [
      {
        path: '/o/:orgSlug/p/:projectSlug/ajustes',
        element: <Outlet context={context} />,
        children: [
          {
            path: '',
            element: <AjustesLayout />,
            children: [
              { path: 'general', element: <p>pantalla general</p> },
              { path: 'miembros', element: <p>pantalla miembros</p> },
            ],
          },
        ],
      },
    ],
    { initialEntries: [initialPath] },
  );
  render(<RouterProvider router={router} />);
}

function ajustesNav(): HTMLElement {
  return screen.getByRole('navigation', { name: 'Ajustes' });
}

/** The visible labels of one group, in the order the nav draws them. */
function labelsOf(title: string): (string | null)[] {
  return within(within(ajustesNav()).getByRole('group', { name: title }))
    .getAllByRole('link')
    .map((link) => link.firstElementChild!.textContent);
}

const PROJECT_DESTINATIONS = ['General', 'Miembros', 'Tokens de CI', 'Auditoría'];

describe('AjustesLayout', () => {
  it('renders the project/org header, sub-nav and the active screen', () => {
    renderLayout('/o/acme/p/web/ajustes/general');

    expect(screen.getByRole('heading', { name: 'Ajustes' })).toBeTruthy();
    expect(screen.getByText('Proyecto Web, organización Acme')).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Ajustes' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Miembros' })).toBeTruthy();
    expect(screen.getByText('pantalla general')).toBeTruthy();
  });

  it('is one menu: your account first, then this project, with a sentence per section (WO-1403)', () => {
    renderLayout('/o/acme/p/web/ajustes/general');

    expect(within(ajustesNav()).getAllByRole('group').map((group) => group.firstElementChild!.textContent)).toEqual(['Mi cuenta', 'Este proyecto']);
    expect(labelsOf('Este proyecto')).toEqual(PROJECT_DESTINATIONS);
    expect(labelsOf('Mi cuenta')).toEqual(['Perfil', 'Tokens personales']);
    for (const link of within(ajustesNav()).getAllByRole('link')) {
      expect(link.lastElementChild!.textContent).toMatch(/\.$/);
    }
  });

  it('offers only destinations that exist: no SSO, no integrations, none of the organisation screens (FB-035)', () => {
    renderLayout('/o/acme/p/web/ajustes/general');

    for (const name of [/SSO/i, /Integraciones/i, /Miembros de la organización/i]) expect(screen.queryByRole('link', { name })).toBeNull();
    expect(within(ajustesNav()).getAllByRole('link')).toHaveLength(6);
  });

  it('points the account group at the organization-level screens, where those two now live (SDD-089/WO-697)', () => {
    renderLayout('/o/acme/p/web/ajustes/general');

    const hrefs = within(ajustesNav()).getAllByRole('link').map((a) => a.getAttribute('href'));
    expect(hrefs).toEqual([
      '/o/acme/ajustes/perfil?proyecto=web',
      '/o/acme/ajustes/tokens-personales?proyecto=web',
      '/o/acme/p/web/ajustes/general',
      '/o/acme/p/web/ajustes/miembros',
      '/o/acme/p/web/ajustes/tokens',
      '/o/acme/p/web/ajustes/auditoria',
    ]);
  });

  it('marks the screen you are on', () => {
    renderLayout('/o/acme/p/web/ajustes/miembros');

    expect(screen.getByRole('link', { name: 'Miembros' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: 'General' }).getAttribute('aria-current')).toBeNull();
  });

  it('switches to the miembros screen for that path', () => {
    renderLayout('/o/acme/p/web/ajustes/miembros');

    expect(screen.getByText('pantalla miembros')).toBeTruthy();
  });

  it('with a viewer on the project offers only General and the account, never a destination that answers "no tenés permiso" (SDD-089 §D6, WO-698)', () => {
    renderLayout('/o/acme/p/web/ajustes/general', makeProjectShellContext('member', 'viewer'));

    for (const name of ['Miembros', 'Tokens de CI', 'Auditoría']) expect(screen.queryByRole('link', { name })).toBeNull();
    expect(labelsOf('Este proyecto')).toEqual(['General']);
    expect(labelsOf('Mi cuenta')).toEqual(['Perfil', 'Tokens personales']);
    expect(within(ajustesNav()).getAllByRole('link')).toHaveLength(3);
  });

  it('keeps the four project destinations for a project admin — and for an org owner, who inherits admin (WO-698)', () => {
    renderLayout('/o/acme/p/web/ajustes/general', makeProjectShellContext('member', 'admin'));
    expect(labelsOf('Este proyecto')).toEqual(PROJECT_DESTINATIONS);

    cleanup();
    renderLayout('/o/acme/p/web/ajustes/general', makeProjectShellContext('owner', 'viewer'));
    expect(labelsOf('Este proyecto')).toEqual(PROJECT_DESTINATIONS);
  });

  it('offers each project destination from its own permission, not from the permission all three happen to share today (WO-698)', () => {
    const destinations: readonly (readonly [PermissionAction, string])[] = [
      ['manage_members', 'Miembros'],
      ['manage_ci_tokens', 'Tokens de CI'],
      ['manage_project_settings', 'Auditoría'],
    ];

    for (const [granted, label] of destinations) {
      vi.mocked(can).mockImplementation((_subject, asked) => asked === granted);
      renderLayout('/o/acme/p/web/ajustes/general', makeProjectShellContext('member', 'viewer'));

      expect(labelsOf('Este proyecto')).toEqual(['General', label]);
      cleanup();
    }
  });

  it('never draws an empty group: the project group keeps its title when General is all that is left (WO-698)', () => {
    for (const orgRole of ORG_ROLES) {
      for (const myRole of PROJECT_ROLES) {
        renderLayout('/o/acme/p/web/ajustes/general', makeProjectShellContext(orgRole, myRole));

        for (const group of within(ajustesNav()).getAllByRole('group')) {
          expect(within(group).getAllByRole('link').length).toBeGreaterThan(0);
        }
        expect(within(ajustesNav()).getByRole('group', { name: 'Mi cuenta' })).toBeTruthy();
        expect(labelsOf('Este proyecto')[0]).toBe('General');
        expect(labelsOf('Mi cuenta')).toHaveLength(2);

        cleanup();
      }
    }
  });
});

describe('the account screens inside the same menu (WO-1403)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function renderAccount(url: string) {
    const org = makeOrgSummary();
    const router = createMemoryRouter(
      [
        {
          path: '/o/:orgSlug',
          element: <Outlet context={{ orgSlug: org.slug, organizations: [org], currentOrg: org }} />,
          children: [{ element: <AjustesCuentaLayout />, children: [{ path: 'ajustes/perfil', element: <p>pantalla perfil</p> }] }],
        },
      ],
      { initialEntries: [url] },
    );
    render(<RouterProvider router={router} />);
  }

  it('offers the project group to who came from a project, and marks the current screen', async () => {
    vi.spyOn(client, 'getProjectsOverview').mockResolvedValue([makeProjectOverview()]);
    renderAccount('/o/acme/ajustes/perfil?proyecto=web');

    expect(await screen.findByRole('group', { name: 'Este proyecto' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Perfil' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByText('pantalla perfil')).toBeTruthy();
  });

  it('offers only the account to who did not', () => {
    const list = vi.spyOn(client, 'getProjectsOverview');
    renderAccount('/o/acme/ajustes/perfil');

    expect(labelsOf('Mi cuenta')).toEqual(['Perfil', 'Tokens personales']);
    expect(screen.queryByRole('group', { name: 'Este proyecto' })).toBeNull();
    expect(list).not.toHaveBeenCalled();
  });
});

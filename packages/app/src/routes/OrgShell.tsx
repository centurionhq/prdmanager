/**
 * Layout for every `/o/:orgSlug/*` route (SDD-006 §Dashboard shell, WO-117): the org switcher, the
 * primary nav (projects / members / audit / profile / personal tokens), the user menu and an `<Outlet>` for the
 * nested screen. Nested routes read the resolved organization via `useOrgShellContext()` instead of
 * re-fetching `listOrganizations()` themselves.
 *
 * SDD-089/WO-697: the two account screens (perfil, tokens personales) now live at the organization level
 * and are reachable from here without belonging to any project, so the nav links them directly (Perfil and
 * Tokens) instead of sending Tokens through the legacy `/settings/tokens` redirect.
 *
 * An account screen opened from a project (`?proyecto=`) keeps that project's shell instead of this header.
 */
import { useEffect, useState, type ReactElement } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate, useOutletContext, useParams } from 'react-router';
import type { OrganizationSummary, ProjectOverviewDto } from '@prdm/contracts';
import { getProjectsOverview, getSession, listOrganizations, setActiveOrganization } from '../api/client.js';
import { errorMessage } from '../api/error-message.js';
import { LoadErrorPage } from '../components/LoadErrorPage.js';
import { FormNotice } from '../components/FormNotice.js';
import { PROJECT_PARAM } from '../components/SettingsNav/account-path.js';
import { AppShell } from '../components/shell/AppShell.js';
import { UserMenu } from '../components/UserMenu/UserMenu.js';
import { LoadingState } from '@prdm/ui';
import styles from '../styles/dashboard.module.css';
import { localizePath } from '../lib/localized-path.js';
import { shellDataFor } from './shell-data.js';
import { routeShellMessages } from './shell.messages.js';

/** The paths the personal-tokens screen answers on: its organization-level home (SDD-089) and the two
 * legacy entry points (`/settings/tokens`, `.../p/:projectSlug/ajustes/tokens-personales`) that now
 * redirect there. */
const ACCOUNT_PATH = /^\/o\/[^/]+\/ajustes\/(?:perfil|tokens-personales)$/;
const PERSONAL_TOKENS_PATH = /^\/o\/[^/]+\/(?:p\/[^/]+\/)?ajustes\/tokens-personales$/;

/** SDD-077 D3: `NavLink` decides the current org destination and the stylesheet tells it apart by weight + color. */
function orgNavLinkClass({ isActive }: { isActive: boolean }): string | undefined {
  return isActive ? styles.active : undefined;
}

/** SDD-077 D3: the Tokens item covers paths that share no prefix — the legacy entry point, the project screen
 * it redirects to and the organization-level home it lands on (SDD-089) — so `NavLink`'s own matcher (which is
 * what declares `aria-current`) cannot mark it. This is the single hand-written exception SDD-077's
 * "alternativas descartadas" allows. */
function isTokensPath(pathname: string): boolean {
  return pathname === '/settings/tokens' || PERSONAL_TOKENS_PATH.test(pathname);
}

export interface OrgShellContext {
  orgSlug: string;
  organizations: OrganizationSummary[];
  currentOrg: OrganizationSummary;
  /** The project an account screen was opened from. */
  accountProject?: ProjectOverviewDto | undefined;
}

/** Nested route components (`ProjectsDashboard`, org/project settings screens) call this instead of
 * re-fetching the organization list themselves. */
export function useOrgShellContext(): OrgShellContext {
  return useOutletContext<OrgShellContext>();
}

/** SDD-089/WO-697: the account screens (perfil, tokens personales) live at the organization level and are
 * reachable from either shell. They only need the slug the shell already resolved from the URL — never
 * `listOrganizations()[0]` (WO-607/FB-083) — and, since `ProjectShellContext extends OrgShellContext`, this
 * works unchanged whether the screen is mounted under `OrgShell` or under `ProjectShell`. */
export function useShellOrgSlug(): string {
  return useOrgShellContext().orgSlug;
}

interface CameFrom {
  readonly key: string;
  readonly project?: ProjectOverviewDto | undefined;
  readonly personName: string | null;
}

/** The project of `?proyecto=` on an account screen. `loading` while it is not known which shell to draw. */
function useCameFrom(orgSlug: string | undefined, projectSlug: string | null): { loading: boolean; cameFrom: CameFrom | undefined } {
  const [loaded, setLoaded] = useState<CameFrom | null>(null);
  const key = orgSlug && projectSlug ? `${orgSlug}/${projectSlug}` : null;

  useEffect(() => {
    if (!orgSlug || !projectSlug) return undefined;
    let cancelled = false;
    const found = `${orgSlug}/${projectSlug}`;
    Promise.all([getProjectsOverview(orgSlug), getSession()])
      .then(([projects, session]) => {
        if (cancelled) return;
        const project = projects.find((candidate) => candidate.slug === projectSlug);
        setLoaded({ key: found, project, personName: session?.user.name ?? session?.user.email ?? null });
      })
      // The screen works without the project: it is only a way back.
      .catch((err: unknown) => {
        console.warn('could not read the project of the account screen', err);
        if (!cancelled) setLoaded({ key: found, personName: null });
      });
    return () => {
      cancelled = true;
    };
  }, [orgSlug, projectSlug]);

  const cameFrom = loaded?.key === key ? loaded : undefined;
  return { loading: key !== null && !cameFrom, cameFrom };
}

export function OrgShell(): ReactElement {
  const { orgSlug } = useParams<{ orgSlug: string }>();
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const [organizations, setOrganizations] = useState<OrganizationSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const isAccountScreen = ACCOUNT_PATH.test(localizePath(pathname, 'es'));
  const { loading, cameFrom } = useCameFrom(orgSlug, isAccountScreen ? new URLSearchParams(search).get(PROJECT_PARAM) : null);

  useEffect(() => {
    let cancelled = false;
    listOrganizations()
      .then((orgs) => {
        if (!cancelled) setOrganizations(orgs);
      })
      .catch((err) => {
        if (!cancelled) setError(errorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, [orgSlug]);

  async function handleSwitch(nextSlug: string): Promise<void> {
    const next = organizations?.find((org) => org.slug === nextSlug);
    if (!next) return;
    try {
      await setActiveOrganization(next.id);
    } finally {
      navigate(`/o/${next.slug}`);
    }
  }

  if (error) {
    return <LoadErrorPage message={error} />;
  }

  if (!organizations || loading) {
    return <LoadingState label={routeShellMessages().loadingOrgs} />;
  }

  const currentOrg = organizations.find((org) => org.slug === orgSlug);

  // Un switcher solo existe si hay algo que cambiar (SDD-077 D1); con una sola organización se
  // muestra su nombre como texto estático (o nada, si la organización pedida no existe).
  let switcher: ReactElement | null = null;
  if (organizations.length > 1) {
    switcher = (
      <select
        id="org-switcher"
        name="organization"
        className={styles.orgSwitcher}
        value={currentOrg?.slug ?? ''}
        onChange={(e) => void handleSwitch(e.target.value)}
        aria-label={routeShellMessages().organization}
      >
        {currentOrg ? null : (
          <option value="" disabled>
            {routeShellMessages().chooseOrg}
          </option>
        )}
        {organizations.map((org) => (
          <option key={org.id} value={org.slug}>
            {org.name}
          </option>
        ))}
      </select>
    );
  } else if (currentOrg) {
    switcher = <span className={styles.orgName}>{currentOrg.name}</span>;
  }
  const tokensActive = isTokensPath(localizePath(pathname, 'es'));
  // SDD-089/WO-697: Tokens points straight at the organization-level screen. Only the not-found branch
  // (no resolved organization to build a path from) falls back to the legacy entry point, which redirects.
  const tokensLink = (
    <Link
      to={currentOrg ? `/o/${currentOrg.slug}/ajustes/tokens-personales${search}` : '/settings/tokens'}
      aria-current={tokensActive ? 'page' : undefined}
      className={tokensActive ? styles.active : undefined}
    >
      {routeShellMessages().tokens}
    </Link>
  );
  if (!currentOrg) {
    return (
      <div className={styles.shell}>
        <header className={styles.header}>
          <span className={styles.brand}>prdm</span>
          {switcher}
          <nav className={styles.nav}>
            {tokensLink}
            <UserMenu placement="down" />
          </nav>
        </header>
        <main className={styles.content}>
          <FormNotice title={routeShellMessages().orgNotFound} subtitle={routeShellMessages().orgNotFoundBody} />
        </main>
      </div>
    );
  }

  const context: OrgShellContext = { orgSlug: currentOrg.slug, organizations, currentOrg, accountProject: cameFrom?.project };
  if (cameFrom?.project) {
    return (
      <AppShell data={shellDataFor(currentOrg, cameFrom.project, cameFrom.personName)}>
        <Outlet context={context} />
      </AppShell>
    );
  }

  return (
    <div className={styles.shell}>
      <header className={styles.header}>
        <span className={styles.brand}>prdm</span>
        {switcher}
        <nav className={styles.nav}>
          <NavLink to={`/o/${currentOrg.slug}`} end className={orgNavLinkClass}>
            {routeShellMessages().projects}
          </NavLink>
          <NavLink to={localizePath(`/o/${currentOrg.slug}/ajustes/miembros`)} end className={orgNavLinkClass}>
            {routeShellMessages().members}
          </NavLink>
          <NavLink to={localizePath(`/o/${currentOrg.slug}/ajustes/auditoria`)} end className={orgNavLinkClass}>
            {routeShellMessages().audit}
          </NavLink>
          <NavLink to={`${localizePath(`/o/${currentOrg.slug}/ajustes/perfil`)}${search}`} end className={orgNavLinkClass}>
            {routeShellMessages().profile}
          </NavLink>
          {tokensLink}
          <UserMenu placement="down" profileTo={`/o/${currentOrg.slug}/ajustes/perfil${search}`} />
        </nav>
      </header>
      <main className={styles.content}>
        <Outlet context={context} />
      </main>
    </div>
  );
}

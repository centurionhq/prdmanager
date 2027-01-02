/**
 * `/o/:orgSlug/p/:projectSlug` (SDD-013 §"Shell y router", ADR-008): resolves the real organization and
 * project from the API (never from constants) and renders the Centurion Factory `AppShell` around every
 * nested screen. Deliberately its own top-level route rather than nested inside `OrgShell` — that keeps
 * `AppShell`'s sidebar as the *only* persistent chrome once a project is selected, instead of stacking it
 * under `OrgShell`'s own header (which stays for the org-level `/o/:orgSlug` routes, before a project is
 * chosen). Its own outlet context is a superset of {@link OrgShellContext}, so every existing screen that
 * already calls `useOrgShellContext()` (`DocumentWorkbench`, `DriftDashboard`, ...) keeps working unchanged
 * once mounted under this shell instead.
 */
import { useEffect, useState, type ReactElement } from 'react';
import { Outlet, useOutletContext, useParams } from 'react-router';
import {
  PROJECT_ROLES,
  type OrganizationSummary,
  type PermissionSubject,
  type ProjectOverviewDto,
  type ProjectRole,
} from '@prdm/contracts';
import { LoadingState } from '@prdm/ui';
import { getProjectsOverview, getSession, listOrganizations } from '../api/client.js';
import { errorMessage } from '../api/error-message.js';
import { AppShell, type AppShellData } from '../components/shell/AppShell.js';
import { projectRoleLabel } from '../lib/role-labels.js';
import { LanguageBlock } from '../components/LanguagePicker/LanguageBlock.js';
import { LoadErrorPage } from '../components/LoadErrorPage.js';
import { FormNotice } from '../components/FormNotice.js';
import { NotFoundPanel } from '../components/NotFoundPanel/NotFoundPanel.js';
import type { OrgShellContext } from './OrgShell.js';
import { routeShellMessages } from './shell.messages.js';

export interface ProjectShellContext extends OrgShellContext {
  projectSlug: string;
  project: ProjectOverviewDto;
  subject: PermissionSubject;
  /** How this person is named where the app says what they did. */
  personName: string;
}

/** Nested project screens call this instead of re-fetching the organization/project list themselves. */
export function useProjectShellContext(): ProjectShellContext {
  return useOutletContext<ProjectShellContext>();
}

function asProjectRole(value: string): ProjectRole | undefined {
  return (PROJECT_ROLES as readonly string[]).includes(value) ? (value as ProjectRole) : undefined;
}

interface Loaded {
  organizations: OrganizationSummary[];
  projects: ProjectOverviewDto[];
  /** `null` without a session name or email: named at render time, in the current language. */
  personName: string | null;
}

export function ProjectShell(): ReactElement {
  const { orgSlug, projectSlug } = useParams<{ orgSlug: string; projectSlug: string }>();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoaded(null);
    setError(null);

    if (!orgSlug) return undefined;

    Promise.all([listOrganizations(), getProjectsOverview(orgSlug), getSession()])
      .then(([organizations, projects, session]) => {
        if (cancelled) return;
        setLoaded({ organizations, projects, personName: session?.user.name ?? session?.user.email ?? null });
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(errorMessage(err));
      });

    return () => {
      cancelled = true;
    };
  }, [orgSlug, projectSlug]);

  if (error) {
    return <LoadErrorPage message={error} />;
  }

  if (!loaded) {
    return <LoadingState label={routeShellMessages().loadingProject} />;
  }

  const currentOrg = loaded.organizations.find((org) => org.slug === orgSlug);
  const project = loaded.projects.find((p) => p.slug === projectSlug);

  if (!currentOrg) {
    return (
      <FormNotice title={routeShellMessages().orgNotFound} subtitle={routeShellMessages().orgNotFoundBody}>
        <LanguageBlock />
      </FormNotice>
    );
  }

  if (!project) {
    return (
      <NotFoundPanel
        brand="Centurion Factory"
        title={routeShellMessages().projectNotFound}
        body={routeShellMessages().projectNotFoundBody}
        action={{ to: `/o/${currentOrg.slug}`, label: routeShellMessages().seeProjects(currentOrg.name) }}
        footer={<LanguageBlock />}
      />
    );
  }

  const personName = loaded.personName ?? routeShellMessages().you;
  const subject: PermissionSubject = { orgRole: currentOrg.role, projectRole: asProjectRole(project.myRole) };
  const context: ProjectShellContext = {
    orgSlug: currentOrg.slug,
    organizations: loaded.organizations,
    currentOrg,
    projectSlug: project.slug,
    project,
    subject,
    personName,
  };
  const shellData: AppShellData = {
    orgSlug: currentOrg.slug,
    projectSlug: project.slug,
    orgName: currentOrg.name,
    projectName: project.name,
    personName,
    personRole: projectRoleLabel(project.myRole),
    driftErrorCount: project.driftErrors,
  };

  return (
    <AppShell data={shellData}>
      <Outlet context={context} />
    </AppShell>
  );
}

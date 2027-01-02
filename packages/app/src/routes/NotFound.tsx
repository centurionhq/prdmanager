/**
 * The three 404s (SDD-071): the root `*`, the org splat (inside `OrgShell`'s header) and the project splat
 * (inside `ProjectShell`'s sidebar). None redirects: each says what was tried and offers a real way out.
 */
import type { ReactElement } from 'react';
import { useLocation } from 'react-router';
import { useDocumentTitle } from '../hooks/use-document-title.js';
import { LanguageBlock } from '../components/LanguagePicker/LanguageBlock.js';
import { NotFoundPanel } from '../components/NotFoundPanel/NotFoundPanel.js';
import { buildPrimaryNav } from '../components/shell/project-nav.js';
import { useOrgShellContext } from './OrgShell.js';
import { useProjectShellContext } from './ProjectShell.js';
import { routeShellMessages } from './shell.messages.js';

/** The attempted path as the person typed it; a malformed `%` sequence falls back to the raw pathname. */
function useAttemptedPath(): string {
  const { pathname } = useLocation();
  try {
    return decodeURIComponent(pathname);
  } catch {
    return pathname;
  }
}

export function NotFound(): ReactElement {
  useDocumentTitle(routeShellMessages().pageNotFound);
  const path = useAttemptedPath();

  return (
    <NotFoundPanel
      brand="prdm"
      title={routeShellMessages().addressNotFound}
      body={
        <>
          {routeShellMessages().pageBefore}
          <code>{path}</code>
          {routeShellMessages().pageAfter}
        </>
      }
      action={{ to: '/', label: routeShellMessages().backHome }}
      footer={<LanguageBlock />}
    />
  );
}

export function OrgNotFound(): ReactElement {
  useDocumentTitle(routeShellMessages().pageNotFound);
  const path = useAttemptedPath();
  const { orgSlug, currentOrg } = useOrgShellContext();

  return (
    <NotFoundPanel
      title={routeShellMessages().sectionNotFound(currentOrg.name)}
      body={
        <>
          {routeShellMessages().addressBefore}
          <code>{path}</code>
          {routeShellMessages().notASection}
        </>
      }
      action={{ to: `/o/${orgSlug}`, label: routeShellMessages().seeProjects(currentOrg.name) }}
    />
  );
}

export function ProjectNotFound(): ReactElement {
  useDocumentTitle(routeShellMessages().pageNotFound);
  const path = useAttemptedPath();
  const { orgSlug, projectSlug, project } = useProjectShellContext();

  return (
    <NotFoundPanel
      title={routeShellMessages().screenNotFound(project.name)}
      body={
        <>
          {routeShellMessages().addressBefore}
          <code>{path}</code>
          {routeShellMessages().notAScreen}
        </>
      }
      destinations={buildPrimaryNav(orgSlug, projectSlug)}
    />
  );
}

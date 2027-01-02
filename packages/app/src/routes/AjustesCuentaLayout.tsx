/**
 * `/o/:orgSlug/ajustes/{perfil,tokens-personales}` layout (SDD-189): the Ajustes menu around the two account screens.
 * They belong to no project, so the project's group is offered only to who came from one (`?proyecto=`).
 */
import { useEffect, useState, type ReactElement } from 'react';
import { Outlet, useSearchParams } from 'react-router';
import { PROJECT_ROLES, type ProjectOverviewDto, type ProjectRole } from '@prdm/contracts';
import { getProjectsOverview } from '../api/client.js';
import { PROJECT_PARAM } from '../components/SettingsNav/account-path.js';
import { AjustesFrame } from './AjustesFrame.js';
import { useOrgShellContext } from './OrgShell.js';
import { ajustesMessages } from './ajustes.messages.js';

export function AjustesCuentaLayout(): ReactElement {
  const context = useOrgShellContext();
  const { orgSlug, currentOrg } = context;
  const [searchParams] = useSearchParams();
  const projectSlug = searchParams.get(PROJECT_PARAM);
  const [projects, setProjects] = useState<ProjectOverviewDto[]>([]);

  useEffect(() => {
    if (!projectSlug) return undefined;
    let cancelled = false;
    getProjectsOverview(orgSlug)
      .then((next) => {
        if (!cancelled) setProjects(next);
      })
      // The screen works without the project's group: it is only a way back.
      .catch((err: unknown) => console.warn('could not read the project of the settings menu', err));
    return () => {
      cancelled = true;
    };
  }, [orgSlug, projectSlug]);

  const project = projects.find((candidate) => candidate.slug === projectSlug);
  const projectRole = (PROJECT_ROLES as readonly string[]).includes(project?.myRole ?? '') ? (project?.myRole as ProjectRole) : undefined;

  return (
    <AjustesFrame
      orgSlug={orgSlug}
      project={project ? { slug: project.slug, subject: { orgRole: currentOrg.role, projectRole } } : undefined}
      subtitle={project ? ajustesMessages().layout.subtitle(project.name, currentOrg.name) : undefined}
    >
      <Outlet context={context} />
    </AjustesFrame>
  );
}

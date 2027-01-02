/**
 * `/o/:orgSlug/ajustes/{perfil,tokens-personales}` layout (SDD-189): the Ajustes menu around the two account screens.
 * They belong to no project, so the project's group is offered only to who came from one: `OrgShell` resolves it.
 */
import type { ReactElement } from 'react';
import { Outlet } from 'react-router';
import { PROJECT_ROLES, type ProjectRole } from '@prdm/contracts';
import { AjustesFrame } from './AjustesFrame.js';
import { useOrgShellContext } from './OrgShell.js';

export function AjustesCuentaLayout(): ReactElement {
  const context = useOrgShellContext();
  const { orgSlug, currentOrg, accountProject: project } = context;
  const projectRole = (PROJECT_ROLES as readonly string[]).includes(project?.myRole ?? '') ? (project?.myRole as ProjectRole) : undefined;

  return (
    <AjustesFrame
      orgSlug={orgSlug}
      project={project ? { slug: project.slug, subject: { orgRole: currentOrg.role, projectRole } } : undefined}
    >
      <Outlet context={context} />
    </AjustesFrame>
  );
}

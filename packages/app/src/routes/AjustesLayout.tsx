/**
 * `/o/:orgSlug/p/:projectSlug/ajustes/*` layout (SDD-013 §"Shell y router", ADR-008): the project name/org header,
 * the Ajustes menu and an outlet for the active screen. The two account screens stay at the organization level
 * (SDD-089) and draw the same menu through `AjustesCuentaLayout`.
 */
import type { ReactElement } from 'react';
import { Outlet } from 'react-router';
import { AjustesFrame } from './AjustesFrame.js';
import { useProjectShellContext } from './ProjectShell.js';
import { ajustesMessages } from './ajustes.messages.js';

export function AjustesLayout(): ReactElement {
  const context = useProjectShellContext();
  const { orgSlug, projectSlug, project, currentOrg, subject } = context;

  return (
    <AjustesFrame
      orgSlug={orgSlug}
      project={{ slug: projectSlug, subject }}
      subtitle={ajustesMessages().layout.subtitle(project.name, currentOrg.name)}
    >
      <Outlet context={context} />
    </AjustesFrame>
  );
}

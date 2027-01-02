/**
 * `/o/:orgSlug/p/:projectSlug/ajustes/*` layout (SDD-013 §"Shell y router", ADR-008): the Ajustes menu and an outlet for the active screen. The two account screens stay at the organization level
 * (SDD-089) and draw the same menu through `AjustesCuentaLayout`.
 */
import type { ReactElement } from 'react';
import { Outlet } from 'react-router';
import { AjustesFrame } from './AjustesFrame.js';
import { useProjectShellContext } from './ProjectShell.js';

export function AjustesLayout(): ReactElement {
  const context = useProjectShellContext();
  const { orgSlug, projectSlug, subject } = context;

  return (
    <AjustesFrame orgSlug={orgSlug} project={{ slug: projectSlug, subject }}>
      <Outlet context={context} />
    </AjustesFrame>
  );
}

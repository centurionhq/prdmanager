/**
 * `/o/:orgSlug/p/:projectSlug/ajustes/tokens` (SDD-006 §Permisos "tokens de CI", `manage_ci_tokens`,
 * SDD-013 §"Shell y router"): mounts `CiTokensSection` directly — it already fetches its own tokens —
 * gated by `can(subject, 'manage_ci_tokens')`, `subject` coming from `ProjectShell`'s own context.
 */
import type { ReactElement } from 'react';
import { can } from '@prdm/contracts';
import { Notice } from '../components/index.js';
import { CiTokensSection } from './CiTokensSection.js';
import { useDocumentTitle } from '../hooks/use-document-title.js';
import { useProjectShellContext } from './ProjectShell.js';
import { ajustesMessages } from './ajustes.messages.js';

export function AjustesTokens(): ReactElement {
  const t = ajustesMessages().tokens;
  const { orgSlug, projectSlug, subject } = useProjectShellContext();
  useDocumentTitle(t.ciDocumentTitle);

  if (!can(subject, 'manage_ci_tokens')) {
    return <Notice>{t.noPermission}</Notice>;
  }

  return <CiTokensSection orgSlug={orgSlug} projectSlug={projectSlug} />;
}

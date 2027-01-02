/**
 * `/o/:orgSlug/ajustes/auditoria` (SDD-013 §"Shell y router"): the organization-wide redacted audit
 * trail (WO-342's `getOrgAuditLog`), spanning every project plus org-level actions (invitations,
 * membership) — same table, exact-action filter and "Cargar más" keyset pagination as the project-scoped
 * screen (WO-365).
 *
 * Deliberately manages its own `cargando`/`error`/`listo` state instead of `useApiQuery`, for the same
 * reason `AjustesAuditoria.tsx` does: that hook can't append a further page or reset an in-flight fetch
 * when the action filter changes mid-load.
 *
 * SDD-056/PRD-036: the body (filter, table, pagination) is `audit/AuditLogView`, shared with the project's
 * screen. It lives in `OrgShell`, outside the Ajustes side menu, with the same head as the Ajustes screens.
 */
import type { ReactElement } from 'react';
import { SettingsHeader } from '../components/index.js';
import { getOrgAuditFacets, getOrgAuditLog } from '../api/client.js';
import { useDocumentTitle } from '../hooks/use-document-title.js';
import { useOrgShellContext } from './OrgShell.js';
import { AuditLogView } from './audit/AuditLogView.js';
import { auditMessages } from './audit/audit.messages.js';
import styles from './audit/AuditScreen.module.css';

export function OrgAjustesAuditoria(): ReactElement {
  const { orgSlug, currentOrg } = useOrgShellContext();
  const t = auditMessages();
  useDocumentTitle(t.orgDocumentTitle);

  return (
    <div className={styles.screen}>
      <SettingsHeader group="organization" title={t.orgTitle(currentOrg.name)} subtitle={t.orgSubtitle} />
      <AuditLogView scopeKey={orgSlug} recordDescription={t.orgRecordHelp} load={(params) => getOrgAuditLog(orgSlug, params)} loadFacets={() => getOrgAuditFacets(orgSlug)} />
    </div>
  );
}

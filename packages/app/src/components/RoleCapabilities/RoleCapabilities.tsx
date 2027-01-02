import { useId, type ReactElement } from 'react';
import { can, PROJECT_ROLES, type PermissionAction } from '@prdm/contracts';
import { projectRoleLabel } from '../../lib/role-labels.js';
import { roleCapabilitiesMessages } from './role-capabilities.messages.js';
import styles from './RoleCapabilities.module.css';

/** The rows PRD-056 lists, in its order, each one a real action of the permission matrix. */
const CAPABILITIES = [
  'view',
  'comment',
  'edit_document',
  'publish',
  'claim_work_order',
  'acknowledge_drift',
  'close_feature',
  'manage_members',
] as const satisfies readonly PermissionAction[];

function Answer({ allowed }: { readonly allowed: boolean }): ReactElement {
  const t = roleCapabilitiesMessages();
  if (allowed) {
    return (
      <span className={styles.yes}>
        <i className={styles.mark} aria-hidden="true" />
        {t.yes}
      </span>
    );
  }
  return (
    <span className={styles.no}>
      <span aria-hidden="true">—</span>
      <span className="visually-hidden">{t.no}</span>
    </span>
  );
}

/**
 * «Qué puede hacer cada rol»: every yes/no comes from `can()` in `@prdm/contracts`, never from a copy of the
 * matrix. Under a narrow screen the table scrolls sideways inside its own region (focusable, so a keyboard can
 * scroll it) while the capability names stay put.
 */
export function RoleCapabilities({ labelledBy }: { readonly labelledBy?: string }): ReactElement {
  const t = roleCapabilitiesMessages();
  const ownTitleId = useId();
  const titleId = labelledBy ?? ownTitleId;
  return (
    <section className={styles.section}>
      {labelledBy ? null : (
        <div className={styles.heading}>
          <h3 id={titleId} className={styles.title}>
            {t.title}
          </h3>
          <p className={styles.hint}>{t.hint}</p>
        </div>
      )}
      <div className={styles.scroll} role="region" aria-labelledby={titleId} tabIndex={0}>
        <table className={styles.table}>
          <caption className="visually-hidden">{t.title}</caption>
          <thead>
            <tr>
              <th scope="col">{t.capability}</th>
              {PROJECT_ROLES.map((role) => (
                <th key={role} scope="col">
                  {projectRoleLabel(role)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {CAPABILITIES.map((action) => (
              <tr key={action}>
                <th scope="row">{t.actions[action]}</th>
                {PROJECT_ROLES.map((role) => (
                  <td key={role}>
                    <Answer allowed={can({ projectRole: role }, action)} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

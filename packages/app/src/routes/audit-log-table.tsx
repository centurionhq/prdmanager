/**
 * Shared presentational table for both the project and organization audit-log screens (SDD-013
 * §"Shell y router"), built on the ported `DataTable` (WO-348).
 */
import type { ReactElement } from 'react';
import type { AuditLogEntryDto } from '@prdm/contracts';
import { DataTable, type DataTableColumn } from '../components/index.js';
import { localeTag } from '../i18n/index.js';
import { actorDisplay } from './audit/actor-display.js';
import { actionLabel, auditMessages } from './audit/audit.messages.js';
import { targetDisplay } from './audit/target-display.js';
import styles from './audit-log-table.module.css';

function columns(): readonly DataTableColumn<AuditLogEntryDto>[] {
  const t = auditMessages();
  return [
    {
      key: 'createdAt',
      header: t.when,
      render: (row) => {
        const at = new Date(row.createdAt);
        return (
          <time className={styles.when} dateTime={row.createdAt}>
            <span>{at.toLocaleDateString(localeTag(), { day: '2-digit', month: '2-digit', year: 'numeric' })}</span>
            <span className={styles.hour}>{at.toLocaleTimeString(localeTag(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}</span>
          </time>
        );
      },
    },
    {
      key: 'actor',
      header: t.who,
      render: (row) => {
        const { text, title } = actorDisplay(row.actor);
        return (
          <span className={styles.who} title={title}>
            {text}
          </span>
        );
      },
    },
    // The raw code stays as the tooltip: it is what the exact-action filter takes.
    { key: 'action', header: t.action, render: (row) => <span title={row.action}>{actionLabel(row.action)}</span> },
    {
      key: 'target',
      header: t.target,
      render: (row) => {
        const { text, title } = targetDisplay(row.action, row.target);
        return (
          <span className={styles.target} title={title}>
            {text}
          </span>
        );
      },
    },
  ];
}

export function AuditLogTable({ items }: { readonly items: readonly AuditLogEntryDto[] }): ReactElement {
  return <DataTable variant="ruled" caption={auditMessages().tableCaption} columns={columns()} rows={items} getRowId={(row) => row.id} />;
}

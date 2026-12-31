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

function columns(): readonly DataTableColumn<AuditLogEntryDto>[] {
  const t = auditMessages();
  return [
    { key: 'createdAt', header: t.when, render: (row) => new Date(row.createdAt).toLocaleString(localeTag()), sortValue: (row) => row.createdAt },
    {
      key: 'actor',
      header: t.who,
      render: (row) => {
        const { text, title } = actorDisplay(row.actor);
        return <span title={title}>{text}</span>;
      },
    },
    // The raw code stays as the tooltip: it is what the exact-action filter takes.
    { key: 'action', header: t.action, render: (row) => <span title={row.action}>{actionLabel(row.action)}</span> },
    { key: 'target', header: t.target, render: (row) => row.target },
  ];
}

export function AuditLogTable({ items }: { readonly items: readonly AuditLogEntryDto[] }): ReactElement {
  return <DataTable caption={auditMessages().tableCaption} columns={columns()} rows={items} getRowId={(row) => row.id} />;
}

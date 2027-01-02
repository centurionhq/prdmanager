/**
 * The list of a person's or a project's tokens (SDD-056/PRD-036 R2, canvas `AjustesTokens.dc.html`), on the
 * design system's `DataTable`: sortable-ready, stacks under 640px, real `<table>` semantics. It only ever shows
 * what `TokenSummaryDto` carries -- never a secret or its hash -- and a revoked token offers no action.
 *
 * SDD-062/WO-718 D1: the table revokes nothing. It hands the whole token to the consumer, which owns the
 * `ConfirmDialog` and the mutation's `pending`/`error`; without the full token the confirmation could not
 * name the resource being revoked.
 */
import type { ReactElement } from 'react';
import type { TokenSummaryDto } from '@prdm/contracts';
import { formatDate } from '../lib/format-date.js';
import { Button, DataTable, EmptyState, IdTag, type DataTableColumn } from './index.js';
import styles from './TokenTable.module.css';
import { tokenMessages } from './tokens.messages.js';

type TokenState = 'activo' | 'vencido' | 'revocado';

/** The scheme and a few characters: enough to tell tokens apart on one line. The whole prefix is the tooltip. */
const SHORT_PREFIX_LENGTH = 13;

function shortPrefix(prefix: string): string {
  return prefix.length > SHORT_PREFIX_LENGTH + 1 ? `${prefix.slice(0, SHORT_PREFIX_LENGTH)}…` : prefix;
}

function stateOf(token: TokenSummaryDto): TokenState {
  if (token.revokedAt) return 'revocado';
  if (new Date(token.expiresAt).getTime() < Date.now()) return 'vencido';
  return 'activo';
}

export function TokenTable({ tokens, onRevoke }: { tokens: TokenSummaryDto[]; onRevoke: (token: TokenSummaryDto) => void }): ReactElement {
  const t = tokenMessages();
  // The server's list is of strings: a scope this build does not know shows only its raw name.
  const scopeLabels: Partial<Record<string, { readonly label: string }>> = t.scopeInfo;
  if (tokens.length === 0) {
    return <EmptyState title={t.emptyTitle} body={t.emptyBody} />;
  }

  const columns: readonly DataTableColumn<TokenSummaryDto>[] = [
    {
      key: 'name',
      header: t.name,
      render: (token) => <span className={styles.name}>{token.name}</span>,
      sortValue: (token) => token.name,
    },
    { key: 'prefix', header: t.prefix, render: (token) => <span className={styles.prefix} title={token.prefix}><IdTag id={shortPrefix(token.prefix)} tone="muted" /></span> },
    {
      key: 'scopes',
      header: t.scope,
      stack: 'block',
      render: (token) => (
        <span className={styles.scopes}>
          {token.scopes.map((scope) => (
            <span key={scope} className={styles.scopeItem}>
              <span className={`id ${styles.scope}`}>{scope}</span>
              <span className={styles.scopeLabel}>{scopeLabels[scope]?.label}</span>
            </span>
          ))}
        </span>
      ),
    },
    { key: 'expires', header: t.expires, render: (token) => <span className={styles.date}>{formatDate(token.expiresAt)}</span>, sortValue: (token) => token.expiresAt },
    { key: 'used', header: t.lastUsed, render: (token) => (token.lastUsedAt ? <span className={styles.date}>{formatDate(token.lastUsedAt)}</span> : t.never) },
    {
      key: 'state',
      header: t.status,
      render: (token) => {
        const state = stateOf(token);
        return (
          <span className={styles.state}>
            <span className={`${styles.mark} ${styles[state]}`} aria-hidden="true" />
            {t.state[state]}
          </span>
        );
      },
    },
    {
      key: 'actions',
      header: t.actions,
      align: 'end',
      render: (token) =>
        token.revokedAt ? (
          <span aria-hidden="true">—</span>
        ) : (
          <Button type="button" variant="destructive" size="sm" aria-label={t.revokeNamed(token.name)} onClick={() => onRevoke(token)}>
            {t.revoke}
          </Button>
        ),
    },
  ];

  return (
    <div className={styles.table}>
      <DataTable caption={t.caption} columns={columns} rows={tokens} getRowId={(token) => token.id} />
    </div>
  );
}

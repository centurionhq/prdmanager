/**
 * «Propios» (SDD-154, decision C2; canvas `Construir-Catalogo-Propio.dc.html`): the project's own skills and
 * templates and where each stands. The one under review is shown as plain text, never rendered.
 */
import { useState, type ReactElement } from 'react';
import type { UserContentDetail, UserContentList, UserContentStatus } from '@prdm/contracts';
import { getOwnContent, getOwnContentDetail } from '../../../api/catalog.js';
import { errorMessage } from '../../../api/error-message.js';
import { EmptyState, ErrorState, Skeleton } from '../../../components/index.js';
import { useLoad } from '../use-load.js';
import styles from './Catalog.module.css';
import { typeLabel } from './labels.js';
import { catalogMessages } from './catalog.messages.js';

const ownStatus = (status: UserContentStatus): string => catalogMessages().ownStatuses[status];

export interface UserContentProps {
  readonly orgSlug: string;
  readonly projectSlug: string;
  /** Bumped after each save or review, to read again. */
  readonly version?: number;
  /** The one a card of the conversation asks to review. */
  readonly reviewing?: string | null;
}

function Source({ detail }: { readonly detail: UserContentDetail }): ReactElement {
  return (
    <section aria-label={`${detail.name} v${detail.version}`} className={styles.detail}>
      <h2 className={styles.heading}>
        {detail.name} v{detail.version} <span className={styles.status}>{ownStatus(detail.status)}</span>
      </h2>
      <p className={styles.meta}>{catalogMessages().plainText}</p>
      {detail.files.map((file) => (
        <div key={file.path}>
          {detail.files.length > 1 ? <p className={styles.meta}>{file.path}</p> : null}
          {/* Focusable so that the keyboard can scroll a long one. */}
          <pre className={styles.source} tabIndex={0}>
            {file.content}
          </pre>
        </div>
      ))}
    </section>
  );
}

export function UserContent({ orgSlug, projectSlug, version = 0, reviewing = null }: UserContentProps): ReactElement {
  const [attempt, setAttempt] = useState(0);
  const key = `${orgSlug}/${projectSlug}/${version}/${attempt}/${reviewing ?? ''}`;
  const loaded = useLoad<{ list: UserContentList; detail: UserContentDetail | null }>(key, async () => {
    const [list, detail] = await Promise.all([getOwnContent(orgSlug, projectSlug), reviewing ? getOwnContentDetail(orgSlug, projectSlug, reviewing) : null]);
    return { list, detail };
  });
  const t = catalogMessages();
  if (loaded.dataKey !== key || !loaded.data) {
    return loaded.error ? <ErrorState title={t.ownFailed} body={errorMessage(loaded.error)} onRetry={() => setAttempt((n) => n + 1)} /> : <Skeleton rows={3} />;
  }
  const { list, detail } = loaded.data;

  return (
    <div className={styles.pane}>
      {list.canReview ? null : (
        <p role="note" className={styles.meta}>
          {t.adminOnly}
        </p>
      )}
      {detail ? <Source detail={detail} /> : null}
      {list.items.length === 0 ? (
        <EmptyState title={t.noOwn} body={t.noOwnBody} />
      ) : (
        <ul className={styles.list}>
          {list.items.map((item) => (
            <li key={item.id} className={styles.item}>
              <span className={styles.text}>
                {item.name}
                <span className={styles.meta}>
                  {typeLabel(item.type)} · {item.createdByName} · v{item.version}
                  {item.reason ? ` · ${item.reason}` : ''}
                </span>
              </span>
              <span className={item.status === 'approved' ? styles.ready : styles.status}>{ownStatus(item.status)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

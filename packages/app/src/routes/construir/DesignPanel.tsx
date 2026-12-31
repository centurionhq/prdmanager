/**
 * The side panel of the chosen design (WO-1135, SDD-160): its versions, to look at or restore, or the source of
 * the chosen screen. Looking at a version redraws the design's row on the board, so it lives with the board.
 */
import { useState, type ReactElement } from 'react';
import type { DesignProject } from '@prdm/contracts';
import { ApiClientError } from '../../api/api-client-error.js';
import { listDesignRevisions, restoreDesignRevision } from '../../api/design-revisions.js';
import { getDesignFile } from '../../api/design.js';
import { errorMessage } from '../../api/error-message.js';
import { Button } from '../../components/Button/Button.js';
import { Skeleton } from '../../components/Skeleton/Skeleton.js';
import styles from './DesignPanel.module.css';
import { RevisionList } from './RevisionList.js';
import type { ViewedRevision } from './use-board-frames.js';
import { useLoad } from './use-load.js';
import { designMessages } from './design.messages.js';

export type PanelKind = 'versions' | 'code';

interface Common {
  readonly orgSlug: string;
  readonly projectSlug: string;
  readonly design: DesignProject;
}

export interface DesignPanelProps extends Common {
  readonly kind: PanelKind;
  readonly path: string;
  readonly viewing: ViewedRevision | null;
  readonly onViewing: (viewing: ViewedRevision | null) => void;
  readonly onCompare: (revision: number) => void;
  /** The design was written, or turned out to have moved on: read it again. */
  readonly onChanged: () => void;
  readonly onClose: () => void;
  readonly canRestore?: boolean;
}

function Versions({ orgSlug, projectSlug, design, viewing, onViewing, onChanged, onCompare, canRestore }: Omit<DesignPanelProps, 'kind' | 'path' | 'onClose'>): ReactElement {
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const history = useLoad(`${design.id}:${design.revision}`, () => listDesignRevisions(orgSlug, projectSlug, design.id));
  const revisions = history.dataKey?.startsWith(`${design.id}:`) ? history.data : null;

  function view(number: number | null): void {
    const found = revisions?.find((revision) => revision.number === number);
    onViewing(found ? { designId: design.id, revision: found.number, files: found.files } : null);
  }

  function restore(number: number): void {
    setRestoring(true);
    setRestoreError(null);
    restoreDesignRevision(orgSlug, projectSlug, design.id, number, design.revision).then(
      () => {
        setRestoring(false);
        onViewing(null);
        onChanged();
      },
      (error: unknown) => {
        setRestoring(false);
        setRestoreError(error instanceof ApiClientError && error.status === 409 ? designMessages().movedOnSince : errorMessage(error));
        onChanged();
      },
    );
  }

  if (!revisions) return history.error ? <p role="alert">{errorMessage(history.error)}</p> : <Skeleton rows={3} />;
  return (
    <RevisionList
      revisions={revisions}
      current={design.revision}
      viewing={viewing?.designId === design.id ? viewing.revision : null}
      onView={view}
      onRestore={restore}
      canRestore={canRestore}
      onCompare={onCompare}
      pending={restoring}
      error={restoreError}
    />
  );
}

function Source({ orgSlug, projectSlug, design, path }: Common & { readonly path: string }): ReactElement {
  const key = `${design.id}:${design.revision}:${path}`;
  const source = useLoad(key, () => getDesignFile(orgSlug, projectSlug, design.id, path));
  if (source.dataKey !== key) return source.error ? <p role="alert">{errorMessage(source.error)}</p> : <Skeleton rows={6} />;
  return (
    <pre className={styles.code} tabIndex={0} role="region" aria-label={designMessages().codeOf(path)}>
      {source.data!.content}
    </pre>
  );
}

export function DesignPanel({ kind, onClose, ...props }: DesignPanelProps): ReactElement {
  const { design, path, viewing } = props;
  const t = designMessages();
  const title = kind === 'versions' ? t.versionsTitle(design.title) : t.codeTitle(path);
  return (
    <aside aria-label={title} className={styles.panel}>
      <div className={styles.head}>
        <h3 className={styles.title}>{title}</h3>
        <Button size="sm" variant="ghost" aria-label={t.closePanel} onClick={onClose}>
          ×
        </Button>
      </div>
      <div className={styles.body} tabIndex={0} role="region" aria-label={t.panelContent}>
        {kind === 'versions' ? (
          <Versions key={design.id} {...props} />
        ) : viewing?.designId === design.id ? (
          <p>{t.oldCode}</p>
        ) : (
          <Source key={`${design.id}:${path}`} {...props} />
        )}
      </div>
    </aside>
  );
}

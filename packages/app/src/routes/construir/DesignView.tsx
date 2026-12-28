/** One design in its canvas tab (WO-942): the viewer, the section it illustrates and its versions. */
import { useState, type ReactElement } from 'react';
import { Link } from 'react-router';
import type { DesignProject } from '@prdm/contracts';
import { ApiClientError } from '../../api/api-client-error.js';
import { listDesignRevisions, restoreDesignRevision } from '../../api/design-revisions.js';
import { getDesign, getDesignFile, requestDesignPreview } from '../../api/design.js';
import { errorMessage } from '../../api/error-message.js';
import { Button, DesignPreview, ErrorState, Skeleton, type SelectedElement } from '../../components/index.js';
import { projectBasePath } from '../../components/shell/project-nav.js';
import styles from './CanvasTabs.module.css';
import { RevisionList } from './RevisionList.js';
import { useLoad } from './use-load.js';

export interface DesignViewProps {
  readonly orgSlug: string;
  readonly projectSlug: string;
  readonly design: DesignProject;
  /** The screen last chosen, if any. */
  readonly screen: string | null;
  readonly onScreen: (path: string) => void;
  readonly onSelectElement: (element: SelectedElement) => void;
  readonly onChanged: () => void;
}

export function DesignView({ orgSlug, projectSlug, design, screen: chosen, onScreen, onSelectElement, onChanged }: DesignViewProps): ReactElement {
  const [viewing, setViewing] = useState<number | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const version = `${design.id}:${design.revision}:${retry}`;

  const detail = useLoad(version, () => getDesign(orgSlug, projectSlug, design.id));
  const history = useLoad(historyOpen ? version : null, () => listDesignRevisions(orgSlug, projectSlug, design.id));

  const viewed = viewing === null ? undefined : history.data?.find((item) => item.number === viewing);
  const files = viewed && viewed.files.length > 0 ? viewed.files : (detail.data?.files ?? []);
  const screens = files.map((file) => file.path).filter((path) => path.endsWith('.html'));
  // `index.html` is where a design starts; files come sorted by name.
  const first = screens.includes('index.html') ? 'index.html' : (screens[0] ?? null);
  const screen = chosen !== null && screens.includes(chosen) ? chosen : first;

  const previewKey = screen === null ? null : `${version}:${screen}:${viewing ?? 'current'}`;
  const preview = useLoad(previewKey, () => requestDesignPreview(orgSlug, projectSlug, design.id, viewing === null ? { path: screen! } : { path: screen!, revision: viewing }));
  const sourceKey = screen === null ? null : `${version}:${screen}`;
  const source = useLoad(sourceKey, () => getDesignFile(orgSlug, projectSlug, design.id, screen!));

  function restore(number: number): void {
    setRestoring(true);
    setRestoreError(null);
    restoreDesignRevision(orgSlug, projectSlug, design.id, number, design.revision).then(
      () => {
        setRestoring(false);
        setViewing(null);
        onChanged();
      },
      (err: unknown) => {
        setRestoring(false);
        setRestoreError(err instanceof ApiClientError && err.status === 409 ? 'El diseño cambió desde entonces. Mirá las versiones de nuevo.' : errorMessage(err));
        onChanged();
      },
    );
  }

  /** `null` while it loads. */
  function sourceText(): string | null {
    if (source.dataKey === sourceKey) return source.data?.content ?? null;
    return source.error ? errorMessage(source.error) : null;
  }

  if (!detail.data) {
    return detail.error ? <ErrorState title="No pudimos cargar el diseño" body={errorMessage(detail.error)} onRetry={() => setRetry((n) => n + 1)} /> : <Skeleton rows={6} />;
  }

  const documentPath = design.docId === null ? null : `${projectBasePath(orgSlug, projectSlug)}/documents/${design.docId}`;
  const header = (
    <>
      <span>
        {documentPath && design.sectionAnchor ? (
          <>
            Ilustra: <Link to={`${documentPath}#${design.sectionAnchor}`}>{design.sectionAnchor}</Link>
          </>
        ) : null}
      </span>
      <Button size="sm" aria-expanded={historyOpen} onClick={() => setHistoryOpen(!historyOpen)}>
        Versión {viewing ?? design.revision}
      </Button>
    </>
  );

  return (
    <div className={styles.design}>
      {historyOpen ? (
        <div className={styles.history} tabIndex={0} role="region" aria-label="Versiones del diseño">
          {history.data ? (
            <RevisionList revisions={history.data} current={design.revision} viewing={viewing} onView={setViewing} onRestore={restore} pending={restoring} error={restoreError} />
          ) : history.error ? (
            <p role="alert">{errorMessage(history.error)}</p>
          ) : (
            <Skeleton rows={3} />
          )}
        </div>
      ) : null}
      {screen === null ? (
        <>
          <div className={styles.row}>{header}</div>
          <p className={styles.note}>Este diseño todavía no tiene pantallas.</p>
        </>
      ) : (
        <DesignPreview
          title={design.title}
          screens={screens}
          screen={screen}
          onScreen={onScreen}
          src={preview.dataKey === previewKey ? (preview.data?.url ?? null) : null}
          source={viewing === null ? sourceText() : 'El código de versiones anteriores no se muestra acá.'}
          error={preview.error && preview.dataKey !== previewKey ? errorMessage(preview.error) : null}
          onSelectElement={onSelectElement}
          header={header}
        />
      )}
    </div>
  );
}

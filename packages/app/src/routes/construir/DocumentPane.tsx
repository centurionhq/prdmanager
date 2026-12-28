/**
 * The living document beside the conversation (WO-912): the body as it is being written, what still blocks
 * publishing and the way to the full editor. A collaborative document is read from the same live Yjs text the
 * editor binds to, so the agent's changes arrive without reloading.
 */
import { useEffect, useState, type ReactElement } from 'react';
import { Link, useNavigate } from 'react-router';
import { emptySections } from '@prdm/core/domain';
import { can, type ConstruirJustifyInput, type ConstruirRequirements, type DocumentDetail, type PermissionSubject } from '@prdm/contracts';
import { getDocument } from '../../api/client.js';
import { errorMessage } from '../../api/error-message.js';
import { CollabDocumentProvider, useCollabDocumentContext } from '../../collab/collab-document-context.js';
import { formatCollabDocumentName } from '../../collab/document-name.js';
import { MarkdownPreview } from '../../components/MarkdownPreview.js';
import { Button, ErrorState, IdTag, Skeleton, StatusBadge } from '../../components/index.js';
import { projectBasePath } from '../../components/shell/project-nav.js';
import { documentBody } from '../../lib/document-body.js';
import styles from './DocumentPane.module.css';
import { Justification } from './Justification.js';
import { requirementText } from './requirement-text.js';

export interface DocumentPaneProps {
  readonly orgSlug: string;
  readonly projectSlug: string;
  readonly projectId: string;
  readonly subject: PermissionSubject;
  /** The conversation's document as its `KIND-NNN`; `null` before there is one. */
  readonly documentRef: string | null;
  readonly requirements: ConstruirRequirements | null;
  /** Changes after every turn, so status and requirements are read again. */
  readonly revision: number;
  readonly conversationId: string | null;
  readonly onJustify: (input: ConstruirJustifyInput) => Promise<void>;
}

function Body({ markdown }: { readonly markdown: string }): ReactElement {
  if (markdown.trim() === '') return <p className={styles.muted}>Todavía no tiene contenido.</p>;
  return <MarkdownPreview body={markdown} />;
}

function emptyNotice(empty: readonly string[], publishable: boolean): string {
  const names = empty.map((heading) => heading.replace(/^##\s*/, '')).join(', ');
  const which = empty.length === 1 ? 'está vacía' : 'están vacías';
  return publishable ? `Se puede publicar, pero ${which}: ${names}.` : `También ${which}: ${names}.`;
}

/** The stored body until the live one has synced. */
function LiveBody({ stored, onShown }: { readonly stored: string; readonly onShown: (markdown: string) => void }): ReactElement {
  const { provider, state } = useCollabDocumentContext();
  const [live, setLive] = useState<string | null>(null);

  useEffect(() => {
    if (!provider) return undefined;
    const text = provider.document.getText('body');
    const update = (): void => setLive(text.toString());
    update();
    text.observe(update);
    return () => text.unobserve(update);
  }, [provider]);

  const shown = state.synced && live !== null ? live : stored;
  useEffect(() => onShown(shown), [shown, onShown]);

  return (
    <>
      <p role="status" className={styles.muted}>
        {state.status === 'connected' && state.synced ? 'En vivo' : 'Conectando…'}
      </p>
      <Body markdown={shown} />
    </>
  );
}

function blockers(issues: ConstruirRequirements['issues']): ConstruirRequirements['issues'] {
  return issues.filter((issue) => issue.severity === 'error');
}

export function DocumentPane({ orgSlug, projectSlug, projectId, subject, documentRef, requirements, revision, conversationId, onJustify }: DocumentPaneProps): ReactElement {
  const navigate = useNavigate();
  const [loaded, setLoaded] = useState<DocumentDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [shown, setShown] = useState('');

  useEffect(() => {
    if (documentRef === null) return undefined;
    let cancelled = false;
    setError(null);
    getDocument(orgSlug, projectSlug, documentRef).then(
      (document) => {
        if (!cancelled) setLoaded(document);
      },
      (err: unknown) => {
        if (!cancelled) setError(errorMessage(err));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [orgSlug, projectSlug, documentRef, revision, retry]);

  if (documentRef === null) {
    return (
      <div className={styles.empty}>
        <h2 className={styles.title}>Todavía no hay documento</h2>
        <p className={styles.muted}>Se crea cuando confirmes el tipo y el título. Desde ese momento ves acá cada cambio.</p>
      </div>
    );
  }

  const current = loaded?.docId === documentRef ? loaded : null;
  if (!current) {
    return error ? <ErrorState title="No pudimos cargar el documento" body={error} onRetry={() => setRetry((n) => n + 1)} /> : <Skeleton rows={6} />;
  }

  const stored = documentBody(current.latestVersion?.renderedMarkdown ?? current.publishedRaw ?? '');
  const issues = requirements?.docId === current.docId ? requirements.issues : current.lastValidation;
  const publishable = requirements?.docId === current.docId ? requirements.publishable : issues !== null && blockers(issues).length === 0;
  const missing = issues ? blockers(issues) : [];
  const empty = emptySections(current.kind, current.origin === 'collab' ? shown : stored);
  const editorPath = `${projectBasePath(orgSlug, projectSlug)}/documents/${current.docId}`;

  return (
    <div className={styles.pane}>
      <header className={styles.header}>
        <div className={styles.meta}>
          <IdTag id={current.docId} />
          <StatusBadge kind="workflow" status={current.workflowState} />
        </div>
        <h2 className={styles.title}>{current.title}</h2>
      </header>

      <div className={styles.body} tabIndex={0} role="region" aria-label="Contenido del documento">
        {current.origin === 'collab' ? (
          <CollabDocumentProvider documentName={formatCollabDocumentName(projectId, current.id)} orgSlug={orgSlug} projectSlug={projectSlug} docId={current.docId}>
            <LiveBody stored={stored} onShown={setShown} />
          </CollabDocumentProvider>
        ) : (
          <Body markdown={stored} />
        )}
      </div>

      <footer className={styles.footer}>
        {missing.length > 0 ? (
          <details className={styles.missing} open>
            <summary>{missing.length === 1 ? 'Para publicar falta 1 cosa' : `Para publicar faltan ${missing.length} cosas`}</summary>
            <ul>
              {missing.map((issue, index) => (
                <li key={`${issue.code}-${index}`}>{requirementText(issue)}</li>
              ))}
            </ul>
          </details>
        ) : publishable && empty.length > 0 ? null : (
          <p className={styles.muted}>{publishable ? 'Listo para publicar' : 'Todavía no se revisó qué falta para publicar'}</p>
        )}
        {empty.length > 0 ? <p className={styles.warning}>{emptyNotice(empty, publishable)}</p> : null}
        {current.kind === 'BC' && conversationId !== null && (current.workflowState === 'draft' || current.workflowState === 'in_review') ? (
          <Justification orgSlug={orgSlug} projectSlug={projectSlug} conversationId={conversationId} revision={revision} onJustify={onJustify} />
        ) : null}
        <div className={styles.actions}>
          <Link to={editorPath}>Abrir editor completo</Link>
          {/* Publishing stays in the editor, where the person reviews what goes out. */}
          <Button variant="primary" disabled={!publishable || !can(subject, 'publish')} onClick={() => void navigate(`${editorPath}?panel=validacion`)}>
            Revisar y publicar
          </Button>
        </div>
      </footer>
    </div>
  );
}

/**
 * The living document beside the conversation (WO-912): the body as it is being written, what still blocks
 * publishing and the way to the full editor. A collaborative document is read from the same live Yjs text the
 * editor binds to, so the agent's changes arrive without reloading.
 */
import { useEffect, useState, type ReactElement } from 'react';
import { Link, useSearchParams } from 'react-router';
import { emptySections } from '@prdm/core/domain';
import { can, type ConstruirJustifyInput, type ConstruirRequirements, type DocumentDetail, type PermissionSubject } from '@prdm/contracts';
import { getDocument } from '../../api/client.js';
import { errorMessage } from '../../api/error-message.js';
import { DocumentStateBanner } from '../../components/DocumentStateBanner/DocumentStateBanner.js';
import { CollabDocumentProvider, useCollabDocumentContext } from '../../collab/collab-document-context.js';
import { formatCollabDocumentName } from '../../collab/document-name.js';
import { Button, ErrorState, IdTag, Skeleton, StatusBadge } from '../../components/index.js';
import { documentBody } from '../../lib/document-body.js';
import { DocumentWorkbench } from '../documento/DocumentWorkbench.js';
import styles from './DocumentPane.module.css';
import { DocumentBody, type DocumentBodyProps, type DocumentChanges } from './DocumentBody.js';
import { Justification } from './Justification.js';
import { requirementText } from './requirement-text.js';
import { replaceSection, type Section } from './sections.js';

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
  /** The person took a section as context for their next message; absent without a conversation. */
  readonly onUseAsContext?: (sectionTitle: string) => void;
  /** Every change of this conversation, with its undo. */
  readonly changes: DocumentChanges;
  /** The heading of the full editor: `h1` when the chat, and its title, are out of sight. */
  readonly editorTitle?: 'h1' | 'h2';
}

function emptyNotice(empty: readonly string[], publishable: boolean): string {
  const names = empty.map((heading) => heading.replace(/^##\s*/, '')).join(', ');
  const which = empty.length === 1 ? 'está vacía' : 'están vacías';
  return publishable ? `Se puede publicar, pero ${which}: ${names}.` : `También ${which}: ${names}.`;
}

type BodyProps = Pick<DocumentBodyProps, 'onUseAsContext' | 'changes'>;

/** The stored body until the live one has synced; only the live one can be written. */
function LiveBody({ stored, editable, onShown, onUseAsContext, changes }: BodyProps & { readonly stored: string; readonly editable: boolean; readonly onShown: (markdown: string) => void }): ReactElement {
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

  const connected = state.status === 'connected' && state.synced;
  const shown = state.synced && live !== null ? live : stored;
  useEffect(() => onShown(shown), [shown, onShown]);

  function write(opened: Section, content: string): boolean {
    if (!provider) return false;
    const text = provider.document.getText('body');
    const edit = replaceSection(text.toString(), opened, content);
    if (!edit) return false;
    provider.document.transact(() => {
      text.delete(edit.from, edit.to - edit.from);
      text.insert(edit.from, edit.insert);
    });
    return true;
  }

  return (
    <>
      <p role="status" className={styles.muted}>
        {state.closedByServer ? 'Sin conexión con el documento' : connected ? 'En vivo' : 'Conectando…'}
      </p>
      {state.closedByServer && <DocumentStateBanner variant="cerrado" />}
      <DocumentBody markdown={shown} changes={changes} onUseAsContext={onUseAsContext} onWrite={editable && connected && state.scope === 'read-write' ? write : undefined} />
    </>
  );
}

function blockers(issues: ConstruirRequirements['issues']): ConstruirRequirements['issues'] {
  return issues.filter((issue) => issue.severity === 'error');
}

export function DocumentPane({ orgSlug, projectSlug, projectId, subject, documentRef, requirements, revision, conversationId, onJustify, onUseAsContext, changes, editorTitle = 'h2' }: DocumentPaneProps): ReactElement {
  const [params, setParams] = useSearchParams();
  // The full editor takes the pane's place; which one is in front is in the address, with its panel.
  const panel = params.get('panel');
  const editing = panel !== null || params.has('editor');
  const address = (change: (next: URLSearchParams) => void): string => {
    const next = new URLSearchParams(params);
    change(next);
    return `?${next.toString()}`;
  };
  const [loaded, setLoaded] = useState<DocumentDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [shown, setShown] = useState('');

  useEffect(() => {
    // Read again on the way back from the editor: what was done there shows here.
    if (documentRef === null || editing) return undefined;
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
  }, [orgSlug, projectSlug, documentRef, revision, retry, editing]);

  if (documentRef === null) {
    return (
      <div className={styles.empty}>
        <h2 className={styles.title}>Todavía no hay documento</h2>
        <p className={styles.muted}>Se crea cuando confirmes el tipo y el título. Desde ese momento ves acá cada cambio.</p>
      </div>
    );
  }

  if (editing) {
    return (
      <DocumentWorkbench
        key={documentRef}
        docId={documentRef}
        titleAs={editorTitle}
        initialTab={panel}
        back={
          <Link
            className={styles.back}
            to={{
              search: address((next) => {
                next.delete('editor');
                next.delete('panel');
              }),
            }}
          >
            Volver al documento
          </Link>
        }
      />
    );
  }

  const current = loaded?.docId === documentRef ? loaded : null;
  if (!current) {
    return error ? <ErrorState title="No pudimos cargar el documento" body={error} onRetry={() => setRetry((n) => n + 1)} /> : <Skeleton rows={6} />;
  }

  const stored = documentBody(current.latestVersion?.renderedMarkdown ?? current.publishedRaw ?? '');
  const checked = requirements?.docId === current.docId;
  const issues = checked ? requirements.issues : current.lastValidation;
  const publishable = checked ? requirements.publishable : issues !== null && blockers(issues).length === 0;
  // What a published document had stored when it was last edited is not something it still lacks.
  const settled = !checked && current.workflowState === 'published';
  const missing = issues && !settled ? blockers(issues) : [];
  const empty = emptySections(current.kind, current.origin === 'collab' ? shown : stored);
  const editable = can(subject, 'edit_document') && (current.workflowState === 'draft' || current.workflowState === 'in_review');
  const ownChanges = { ...changes, edits: changes.edits.filter((edit) => edit.docId === current.docId), disabled: changes.disabled || !editable };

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
            <LiveBody stored={stored} editable={editable} onShown={setShown} onUseAsContext={onUseAsContext} changes={ownChanges} />
          </CollabDocumentProvider>
        ) : (
          <DocumentBody markdown={stored} changes={ownChanges} onUseAsContext={onUseAsContext} />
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
          <p className={styles.muted}>{settled ? 'Publicado' : publishable ? 'Listo para publicar' : 'Todavía no se revisó qué falta para publicar'}</p>
        )}
        {empty.length > 0 ? <p className={styles.warning}>{emptyNotice(empty, publishable)}</p> : null}
        {(current.kind === 'BC' || current.kind === 'MRD') && conversationId !== null && (current.workflowState === 'draft' || current.workflowState === 'in_review') ? (
          <Justification orgSlug={orgSlug} projectSlug={projectSlug} conversationId={conversationId} kind={current.kind} revision={revision} onJustify={onJustify} />
        ) : null}
        <div className={styles.actions}>
          <Link to={{ search: address((next) => next.set('editor', '1')) }}>Abrir editor completo</Link>
          {/* Publishing stays in the editor, where the person reviews what goes out. Without a conversation
              nothing has checked the document yet: its Validación tab does. */}
          <Button variant="primary" disabled={(conversationId === null ? missing.length > 0 : !publishable) || !can(subject, 'publish')} onClick={() => setParams((next) => { next.set('panel', 'validacion'); return next; })}>
            Revisar y publicar
          </Button>
        </div>
      </footer>
    </div>
  );
}

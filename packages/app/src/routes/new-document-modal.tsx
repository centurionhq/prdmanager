/**
 * «Crear a mano» (WO-1185, SDD-166): the blank-template form that «Nuevo documento» used to open (SDD-013,
 * WO-356). Creating now starts in Construir, and BC and PRD only there (WO-1196, SDD-167). This stays for a
 * blank document without the model, which the chat cannot do.
 */
import { useState, type FormEvent, type ReactElement } from 'react';
import { documentTitleSchema, TEMPLATE_DOCUMENT_KINDS, type DocumentDetail, type DocumentKind } from '@prdm/contracts';
import { Button, Modal } from '../components/index.js';
import { createDocument } from '../api/client.js';
import { errorMessage } from '../api/error-message.js';
import { useApiMutation } from '../api/use-api-mutation.js';
import { documentoMessages } from './documento/documento.messages.js';
import formStyles from '../styles/forms.module.css';

export interface NewDocumentModalProps {
  readonly orgSlug: string;
  readonly projectSlug: string;
  /** The kind the list is filtered by: the form starts on it when it has a template. */
  readonly filteredKind?: DocumentKind;
  readonly onCreated: (doc: DocumentDetail) => void;
}

const MANUAL_KINDS = TEMPLATE_DOCUMENT_KINDS.filter((kind) => kind !== 'BC' && kind !== 'PRD');
const DEFAULT_KIND: DocumentKind = MANUAL_KINDS[0] ?? 'MRD';

export function NewDocumentModal({ orgSlug, projectSlug, filteredKind, onCreated }: NewDocumentModalProps): ReactElement {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<DocumentKind>(DEFAULT_KIND);
  const [title, setTitle] = useState('');
  const [touched, setTouched] = useState(false);
  const mutation = useApiMutation((input: { kind: DocumentKind; title: string }) => createDocument(orgSlug, projectSlug, input), {
    invalidate: [`documents:${orgSlug}:${projectSlug}`],
  });

  const t = documentoMessages();
  const titleValid = documentTitleSchema.safeParse(title).success;

  function start(): void {
    setKind(MANUAL_KINDS.find((manual) => manual === filteredKind) ?? DEFAULT_KIND);
    setOpen(true);
  }

  function close(): void {
    setOpen(false);
    setTitle('');
    setTouched(false);
  }

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    setTouched(true);
    if (!titleValid) return;

    const document = await mutation.mutate({ kind, title });
    onCreated(document);
    close();
  }

  return (
    <>
      <Button type="button" variant="secondary" onClick={start}>
        {t.createByHand}
      </Button>
      <Modal open={open} title={t.createByHand} onClose={close}>
        <form onSubmit={(event) => void handleSubmit(event)} noValidate>
          <div className={formStyles.field}>
            <label htmlFor="new-document-kind">{t.documentKind}</label>
            <select id="new-document-kind" value={kind} onChange={(e) => setKind(e.target.value as DocumentKind)}>
              {MANUAL_KINDS.map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </select>
          </div>
          <div className={formStyles.field}>
            <label htmlFor="new-document-title">{t.colTitle}</label>
            <input
              id="new-document-title"
              type="text"
              required
              value={title}
              data-touched={touched}
              aria-describedby={touched && !titleValid ? 'new-document-title-hint' : undefined}
              aria-invalid={touched && !titleValid}
              onChange={(e) => setTitle(e.target.value)}
            />
            {touched && !titleValid && (
              <span id="new-document-title-hint" className={formStyles.hint}>
                {t.titleRequired}
              </span>
            )}
          </div>
          {mutation.status === 'error' && (
            <p role="alert" className={formStyles.error}>
              {errorMessage(mutation.error)}
            </p>
          )}
          <div className={formStyles.actions}>
            <Button type="button" variant="secondary" onClick={close}>
              {t.cancel}
            </Button>
            <Button type="submit" variant="primary" disabled={mutation.status === 'cargando'}>
              {t.create}
            </Button>
          </div>
        </form>
      </Modal>
    </>
  );
}

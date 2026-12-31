/** "Cancelar orden" (SDD-064 §WO-B, FB-069; the API still calls it archive): confirms it and demands a category and a reason
 * (WO-838), the same shape `archiveWorkOrderInputSchema` accepts server-side. Cancelling is only offered
 * from the drawer for `pending`/`in_progress`/`out_of_sync` orders, matching `@prdm/core`'s own lifecycle
 * rule. */
import type { ArchiveWorkOrderInput } from '@prdm/contracts';
import { useState, type ReactElement } from 'react';
import { Button, Modal } from '../../components/index.js';
import { ArchiveFields, EMPTY_ARCHIVE_DRAFT, toArchiveInput } from './ArchiveFields.js';
import styles from './ArchiveOrderModal.module.css';
import { ordenesMessages } from './ordenes.messages.js';

export interface ArchiveOrderModalProps {
  readonly open: boolean;
  readonly workOrderId: string;
  readonly submitting: boolean;
  /** Set once a submit attempt fails; cleared by the caller when the modal is reopened/closed. */
  readonly error: string | null;
  readonly onClose: () => void;
  readonly onConfirm: (input: ArchiveWorkOrderInput) => void;
}

export function ArchiveOrderModal({ open, workOrderId, submitting, error, onClose, onConfirm }: ArchiveOrderModalProps): ReactElement {
  const [draft, setDraft] = useState(EMPTY_ARCHIVE_DRAFT);
  const input = toArchiveInput(draft);
  const t = ordenesMessages().archive;

  function handleClose(): void {
    setDraft(EMPTY_ARCHIVE_DRAFT);
    onClose();
  }

  return (
    <Modal
      open={open}
      onClose={handleClose}
      title={t.title}
      description={t.description(workOrderId)}
      size="sm"
      footer={
        <>
          <Button type="button" variant="secondary" onClick={handleClose}>
            {t.back}
          </Button>
          <Button type="button" variant="primary" disabled={submitting || input === null} onClick={() => input && onConfirm(input)}>
            {t.title}
          </Button>
        </>
      }
    >
      <ArchiveFields draft={draft} onChange={setDraft} />
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
    </Modal>
  );
}

/**
 * Confirmation for the batch bar of Órdenes (SDD-086 §D6, FB-147): *Cancelar* demands a category and a
 * reason (WO-838), the same shape `archiveWorkOrderInputSchema` accepts, and *Tomar* picks the assignee exactly
 * like the single-order `ClaimOrderModal`: the caller (`dev:<handle>`) by default, an `agent:<name>`
 * otherwise. Both actions go through `POST .../work-orders/batch`, so this modal never knows about
 * single orders. It is only mounted while an action is pending, so its fields start fresh every time.
 */
import type { ArchiveCategory } from '@prdm/contracts';
import { useId, useState, type ReactElement } from 'react';
import { Button, Modal, TextField } from '../../components/index.js';
import { ArchiveFields, EMPTY_ARCHIVE_DRAFT, toArchiveInput } from './ArchiveFields.js';
import styles from './BatchOrderModal.module.css';
import { ordenesMessages } from './ordenes.messages.js';

/** Same charset the server accepts for an actor (`@prdm/contracts`'s `ACTOR_PATTERN`, name part only). */
const AGENT_NAME_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
export type BatchOrderAction = 'archive' | 'claim';

export interface BatchOrderInput {
  readonly category?: ArchiveCategory;
  readonly reason?: string;
  readonly assignee?: string;
}

export interface BatchOrderModalProps {
  readonly action: BatchOrderAction;
  /** The selection the batch is about; its size is what the copy counts. */
  readonly ids: readonly string[];
  /** The session's handle; `null` disables the "Yo" option, like `ClaimOrderModal`. */
  readonly handle: string | null;
  readonly submitting: boolean;
  readonly error: string | null;
  readonly onClose: () => void;
  readonly onConfirm: (input: BatchOrderInput) => void;
}

type ClaimMode = 'self' | 'agent';

export function BatchOrderModal({ action, ids, handle, submitting, error, onClose, onConfirm }: BatchOrderModalProps): ReactElement {
  const [draft, setDraft] = useState(EMPTY_ARCHIVE_DRAFT);
  const [chosenMode, setChosenMode] = useState<ClaimMode>('self');
  const [agentName, setAgentName] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const { archive, claim } = ordenesMessages();
  const groupName = useId();
  const handleNoteId = useId();
  const isArchive = action === 'archive';
  const mode: ClaimMode = handle === null ? 'agent' : chosenMode;
  const archiveInput = toArchiveInput(draft);

  function handleConfirm(): void {
    if (isArchive) {
      if (archiveInput) onConfirm(archiveInput);
      return;
    }
    if (mode === 'self' && handle !== null) {
      onConfirm({ assignee: `dev:${handle}` });
      return;
    }
    const name = agentName.trim();
    if (!AGENT_NAME_PATTERN.test(name)) {
      setNameError(claim.agentNameError);
      return;
    }
    setNameError(null);
    onConfirm({ assignee: `agent:${name}` });
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={isArchive ? archive.titleMany : claim.titleMany}
      description={
        isArchive ? archive.descriptionMany(ids.length) : claim.descriptionMany(ids.length)
      }
      size="sm"
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose}>
            {isArchive ? archive.back : claim.cancel}
          </Button>
          <Button type="button" variant="primary" disabled={submitting || (isArchive && archiveInput === null)} onClick={handleConfirm}>
            {isArchive ? archive.titleMany : claim.titleMany}
          </Button>
        </>
      }
    >
      {isArchive ? (
        <ArchiveFields draft={draft} onChange={setDraft} />
      ) : (
        <>
          <div
            role="radiogroup"
            aria-label={claim.assignTo}
            aria-describedby={handle === null ? handleNoteId : undefined}
            className={styles.group}
          >
            <label className={[styles.option, handle === null ? styles.optionDisabled : ''].join(' ')}>
              <input
                type="radio"
                name={groupName}
                disabled={handle === null}
                checked={mode === 'self'}
                onChange={() => setChosenMode('self')}
              />
              {handle === null ? claim.meWithoutHandle : claim.me(handle)}
            </label>
            <label className={styles.option}>
              <input type="radio" name={groupName} checked={mode === 'agent'} onChange={() => setChosenMode('agent')} />
              {claim.anAgent}
            </label>
          </div>
          {handle === null ? <p id={handleNoteId} className={styles.note}>{claim.setHandle}</p> : null}
          {mode === 'agent' ? (
            <TextField
              label={claim.agentName}
              value={agentName}
              onChange={(value) => {
                setAgentName(value);
                setNameError(null);
              }}
              hint={claim.agentHint}
              error={nameError}
            />
          ) : null}
        </>
      )}
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
    </Modal>
  );
}

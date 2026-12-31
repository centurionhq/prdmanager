/** "Autorizar force-push" (WO-181): the audited admin override for a CI baseline report whose head_sha
 * doesn't verify as a fast-forward of the registered baseline head (see `authorizeForcePushOverride`'s
 * own doc comment). No endpoint exposes which head_sha a rejected report actually was — the admin pastes
 * it in from the failing CI job's own log line (`code report rejected: ... responded 409`) or from
 * `git log` on the branch that was pushed. */
import { useId, useState, type ChangeEvent, type ReactElement } from 'react';
import { Button, Modal } from '../../components/index.js';
import styles from './AcknowledgeModal.module.css';
import { driftMessages } from './drift.messages.js';

const SHA_PATTERN = /^[0-9a-f]{7,40}$/i;

export interface ForcePushOverrideModalProps {
  readonly open: boolean;
  readonly submitting: boolean;
  readonly onClose: () => void;
  readonly onConfirm: (headSha: string) => void;
}

export function ForcePushOverrideModal({ open, submitting, onClose, onConfirm }: ForcePushOverrideModalProps): ReactElement {
  const [headSha, setHeadSha] = useState('');
  const t = driftMessages();
  const inputId = useId();
  const isValid = SHA_PATTERN.test(headSha.trim());

  function handleChange(event: ChangeEvent<HTMLInputElement>): void {
    setHeadSha(event.target.value);
  }

  function handleClose(): void {
    setHeadSha('');
    onClose();
  }

  return (
    <Modal
      open={open}
      title={t.forcePushTitle}
      onClose={handleClose}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={handleClose}>
            {t.cancel}
          </Button>
          <Button type="button" variant="destructive" disabled={submitting || !isValid} onClick={() => onConfirm(headSha.trim())}>
            {t.authorize}
          </Button>
        </>
      }
    >
      <div className={styles.field}>
        <label htmlFor={inputId} className={styles.label}>
          {t.headShaLabel}
        </label>
        <input
          id={inputId}
          type="text"
          className={styles.select}
          placeholder={t.headShaPlaceholder}
          value={headSha}
          onChange={handleChange}
          autoComplete="off"
          spellCheck={false}
        />
      </div>
      <p className={styles.explanation}>
        {t.forcePushExplanation}
        <code>git log</code>
        {t.forcePushExplanationEnd}
      </p>
      <p className={styles.audit}>{t.recordedInAudit}</p>
    </Modal>
  );
}

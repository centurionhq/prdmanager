import { useState, type ReactElement } from 'react';
import { errorMessage } from '../../api/error-message';
import { Button } from '../Button/Button';
import { CheckboxField } from '../CheckboxField/CheckboxField';
import { IdTag } from '../IdTag/IdTag';
import { Modal } from '../Modal/Modal';
import { SearchField } from '../SearchField/SearchField';
import { TextField } from '../TextField/TextField';
import { documentMessages } from '../document.messages.js';
import styles from './JustificationPicker.module.css';

export interface JustificationCandidate {
  readonly id: string;
  readonly kind: 'FB' | 'ART';
  readonly title: string;
}

export interface JustificationPickerProps {
  readonly open: boolean;
  readonly candidates: readonly JustificationCandidate[];
  /** Whether the person may register a feedback with their own words. */
  readonly canRegister: boolean;
  /** The dialog's question, a whole sentence: languages do not all build it around the same noun. */
  readonly title?: string;
  readonly onSubmit: (input: { ids: string[] } | { text: string }) => Promise<void>;
  readonly onClose: () => void;
}

/**
 * Where the person says what justifies a business case or a MRD (WO-987): existing feedback and artifacts, or their
 * own words, registered as feedback. It only reports the choice; nothing is written until a button is clicked.
 */
export function JustificationPicker({ open, candidates, canRegister, title = documentMessages().justification.defaultTitle, onSubmit, onClose }: JustificationPickerProps): ReactElement {
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const [words, setWords] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const t = documentMessages().justification;
  const needle = query.trim().toLowerCase();
  const shown = candidates.filter((candidate) => `${candidate.id} ${candidate.title}`.toLowerCase().includes(needle));

  async function submit(input: { ids: string[] } | { text: string }): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await onSubmit(input);
      setChosen([]);
      setWords('');
      setQuery('');
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} title={title} description={t.description} onClose={onClose}>
      {candidates.length > 0 ? (
        <section className={styles.section} aria-label={t.existing}>
          <SearchField label={t.search} placeholder={t.searchPlaceholder} value={query} onChange={setQuery} />
          <div className={styles.list}>
            {shown.map((candidate) => (
              <CheckboxField
                key={candidate.id}
                checked={chosen.includes(candidate.id)}
                onChange={(checked) => setChosen((ids) => (checked ? [...ids, candidate.id] : ids.filter((id) => id !== candidate.id)))}
                label={
                  <span className={styles.option}>
                    <IdTag id={candidate.id} />
                    <span>{candidate.title}</span>
                  </span>
                }
              />
            ))}
            {shown.length === 0 ? <p className={styles.muted}>{t.noMatch}</p> : null}
          </div>
          <Button variant="primary" disabled={busy || chosen.length === 0} onClick={() => void submit({ ids: [...chosen] })}>
            {t.use}
          </Button>
        </section>
      ) : (
        <p className={styles.muted}>{t.none}</p>
      )}

      {canRegister ? (
        <section className={`${styles.section} ${styles.words}`} aria-label={t.registerLabel}>
          <TextField label={t.words} hint={t.wordsHint} multiline rows={3} value={words} onChange={setWords} />
          <Button disabled={busy || words.trim() === ''} onClick={() => void submit({ text: words.trim() })}>
            {t.register}
          </Button>
        </section>
      ) : null}

      {error ? (
        <p role="alert" className={styles.error}>
          {t.error(error)}
        </p>
      ) : null}
    </Modal>
  );
}

/** What the agent wrote in the conversation's document, each change with its undo (WO-913, chat side). */
import type { ReactElement } from 'react';
import type { ConstruirDocumentEdit } from '@prdm/contracts';
import { Button } from '../Button/Button';
import styles from './AgentChanges.module.css';
import { chatMessages } from '../chat.messages.js';

export interface AgentChangesProps {
  readonly edits: readonly ConstruirDocumentEdit[];
  readonly onUndo: (editId: string) => void;
  /** Why the last undo did not happen. */
  readonly error: string | null;
  readonly disabled?: boolean;
  /** Its heading and accessible name. */
  readonly title?: string;
}

/** Two calls can carry the same summary: they are told apart. */
function labelled(edits: readonly ConstruirDocumentEdit[]): { edit: ConstruirDocumentEdit; label: string }[] {
  const seen = new Map<string, number>();
  return edits.map((edit) => {
    const base = edit.changedFields ? `${edit.summary} (${edit.changedFields.join(', ')})` : edit.summary;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return { edit, label: count === 1 ? base : `${base} (${count})` };
  });
}

export function AgentChanges({ edits, onUndo, error, disabled = false, title = chatMessages().agentChanges }: AgentChangesProps): ReactElement | null {
  if (edits.length === 0) return null;

  return (
    <section aria-label={title} className={styles.changes}>
      <strong>{title}</strong>
      <ul className={styles.list}>
        {labelled(edits).map(({ edit, label }) => (
          <li key={edit.id} className={styles.change}>
            <span className={edit.undone ? styles.undoneSummary : styles.summary}>{label}</span>
            {edit.undone ? (
              <span className={styles.undone}>{chatMessages().undone}</span>
            ) : (
              <Button variant="ghost" size="sm" className={styles.undo} disabled={disabled} aria-label={chatMessages().undoNamed(label)} onClick={() => onUndo(edit.id)}>
                {chatMessages().undo}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {error ? (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      ) : null}
    </section>
  );
}

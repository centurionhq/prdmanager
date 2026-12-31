/** A change of the agent marked where it landed in the document: who, what and its undo (WO-913). */
import type { ReactElement } from 'react';
import { Button } from '../Button/Button';
import styles from './AgentMark.module.css';
import { chatMessages } from '../chat.messages.js';

export interface AgentMarkProps {
  /** The section it is shown in. */
  readonly place: string;
  readonly summary: string;
  readonly onUndo: () => void;
  /** The same change also wrote elsewhere, so undoing it from here reaches further than this section. */
  readonly elsewhere?: boolean;
  readonly disabled?: boolean;
  /** Why the undo asked from here did not happen. */
  readonly error?: string | null;
}

export function AgentMark({ place, summary, onUndo, disabled = false, error = null, elsewhere = false }: AgentMarkProps): ReactElement {
  return (
    <div role="group" aria-label={chatMessages().changeIn(place)} className={styles.mark}>
      <span className={styles.who}>{chatMessages().agent} · {summary}</span>
      <Button variant="ghost" size="sm" className={styles.undo} disabled={disabled} aria-label={elsewhere ? chatMessages().undoWholeLabel(place, summary) : chatMessages().undoInLabel(place, summary)} onClick={onUndo}>
        {elsewhere ? chatMessages().undoWhole : chatMessages().undo}
      </Button>
      {error ? (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      ) : null}
    </div>
  );
}

export interface AgentTraceProps {
  /** The section it is shown in. */
  readonly place: string;
  /** Changes told whole, with their undo, in an earlier section. */
  readonly changes: readonly { readonly id: string; readonly summary: string; readonly from: string }[];
}

/** A section a change also wrote, marked briefly: the change is told and undone once, where it starts. */
export function AgentTrace({ place, changes }: AgentTraceProps): ReactElement {
  return (
    <div role="group" aria-label={chatMessages().changeIn(place)} className={styles.trace}>
      {chatMessages().agent}
      <span className="visually-hidden">: {changes.map(({ summary, from }) => chatMessages().partOf(summary, from)).join('; ')}</span>
    </div>
  );
}

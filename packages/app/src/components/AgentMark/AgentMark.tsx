/** A change of the agent marked where it landed in the document: who, what and its undo (WO-913). */
import type { ReactElement } from 'react';
import { Button } from '../Button/Button';
import styles from './AgentMark.module.css';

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
    <div role="group" aria-label={`Cambio del agente en ${place}`} className={styles.mark}>
      <span className={styles.who}>Agente · {summary}</span>
      <Button variant="ghost" size="sm" className={styles.undo} disabled={disabled} aria-label={elsewhere ? `Deshacer todo el cambio, también fuera de ${place}: ${summary}` : `Deshacer en ${place}: ${summary}`} onClick={onUndo}>
        {elsewhere ? 'Deshacer todo el cambio' : 'Deshacer'}
      </Button>
      {error ? (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      ) : null}
    </div>
  );
}

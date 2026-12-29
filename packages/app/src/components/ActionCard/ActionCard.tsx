/**
 * A confirmation in the thread (canvas `Construir-Sistema*.dc.html`): nothing is written until the person
 * presses the button. The refusal shows in the card, which stays.
 */
import { useId, useState, type FormEvent, type ReactElement, type ReactNode } from 'react';
import { Button } from '../Button/Button';
import styles from './ActionCard.module.css';

export interface ActionCardProps {
  readonly title: string;
  readonly children?: ReactNode;
  readonly accept: string;
  /** May reject, with the message to show. */
  readonly onAccept: () => void | Promise<void>;
  readonly dismiss?: string;
  readonly onDismiss?: () => void;
  readonly disabled?: boolean;
  /** A second action beside the first one. */
  readonly other?: ReactNode;
}

export function ActionCard({ title, children, accept, onAccept, dismiss, onDismiss, disabled = false, other }: ActionCardProps): ReactElement {
  const titleId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onAccept();
    } catch (refusal: unknown) {
      setError(refusal instanceof Error ? refusal.message : String(refusal));
    }
    setBusy(false);
  }

  return (
    <form aria-labelledby={titleId} className={styles.card} onSubmit={(event) => void submit(event)}>
      <strong id={titleId}>{title}</strong>
      {children}
      {error ? (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      ) : null}
      <div className={styles.actions}>
        <Button type="submit" variant="primary" disabled={disabled || busy}>
          {accept}
        </Button>
        {other}
        {dismiss && onDismiss ? (
          <Button variant="ghost" onClick={onDismiss}>
            {dismiss}
          </Button>
        ) : null}
      </div>
    </form>
  );
}

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactElement } from 'react';
import { AGENT_USER_MESSAGE_MAX_LENGTH } from '@prdm/contracts';
import { Button } from '../Button/Button';
import styles from './ChatComposer.module.css';

export interface ChatComposerProps {
  readonly onSend: (text: string) => void;
  readonly placeholder: string;
  readonly busy?: boolean;
  /** Only meaningful while `busy`: the button that replaces "Enviar". */
  readonly onStop?: () => void;
  readonly disabled?: boolean;
  readonly rows?: number;
  readonly autoFocus?: boolean;
  /** What the next message is about, shown as a chip the person can remove. */
  readonly context?: {
    readonly label: string;
    readonly onRemove: () => void;
    /** The keyboard stays where the thing was picked: something there is worked with it. */
    readonly keepFocus?: boolean;
  } | null;
  /** Room for what the screen appends to the message. */
  readonly reserved?: number;
  /** Each new value brings the keyboard back to the field. */
  readonly focusRequest?: number;
}

/** The chat field. Enter sends; Shift+Enter breaks the line. */
export function ChatComposer({ onSend, placeholder, busy = false, onStop, disabled = false, rows = 2, autoFocus = false, context = null, reserved = 0, focusRequest = 0 }: ChatComposerProps): ReactElement {
  const [text, setText] = useState('');
  const field = useRef<HTMLTextAreaElement>(null);
  const contextLabel = context?.label;
  const keepFocus = context?.keepFocus === true;
  const canSend = !busy && !disabled && text.trim() !== '';

  // Choosing what to talk about is followed by talking about it.
  useEffect(() => {
    if (contextLabel !== undefined && !keepFocus) field.current?.focus();
  }, [contextLabel]);

  useEffect(() => {
    if (focusRequest > 0) field.current?.focus();
  }, [focusRequest]);

  function send(): void {
    if (!canSend) return;
    onSend(text.trim());
    setText('');
  }

  function handleSubmit(event: FormEvent): void {
    event.preventDefault();
    send();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    send();
  }

  return (
    <form className={styles.composer} onSubmit={handleSubmit}>
      {context ? (
        <span className={styles.context}>
          <span className={styles.contextLabel}>{context.label}</span>
          <button type="button" className={styles.remove}
            aria-label="Quitar del contexto"
            onClick={() => {
              context.onRemove();
              field.current?.focus();
            }}
          >
            ×
          </button>
        </span>
      ) : null}
      <textarea
        ref={field}
        className={styles.field}
        aria-label="Mensaje"
        rows={rows}
        autoFocus={autoFocus}
        maxLength={AGENT_USER_MESSAGE_MAX_LENGTH - reserved}
        placeholder={placeholder}
        value={text}
        disabled={disabled}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={handleKeyDown}
      />
      <div className={styles.actions}>
        {busy && onStop ? (
          // Distinct keys: reusing the node would let the click on "Detener" submit what is being written.
          <Button key="stop" onClick={onStop}>
            Detener
          </Button>
        ) : (
          <Button key="send" type="submit" variant="primary" disabled={!canSend}>
            Enviar
          </Button>
        )}
      </div>
    </form>
  );
}

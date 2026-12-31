import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactElement } from 'react';
import { AGENT_USER_MESSAGE_MAX_LENGTH } from '@prdm/contracts';
import { Button } from '../Button/Button';
import { SKETCH_FILE_NAME } from '../SketchPad/SketchPad';
import styles from './ChatComposer.module.css';
import { chatMessages } from '../chat.messages.js';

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
  /** Files that travel with what is asked; without it there is nothing to attach. */
  readonly attachments?: Attachments | null;
}

export interface Attachments {
  readonly files: readonly File[];
  readonly onAdd: (files: File[]) => void;
  readonly onRemove: (file: File) => void;
}

const ACCEPTED_FILES = '.css,.md,.json,.zip,.txt,.html,.csv,.pdf,.png,.jpg,.jpeg,.webp,.gif,.svg';
const IMAGE = /\.(png|jpe?g|webp|gif|svg)$/i;

/** The chat field. Enter sends; Shift+Enter breaks the line. */
export function ChatComposer({ onSend, placeholder, busy = false, onStop, disabled = false, rows = 2, autoFocus = false, context = null, reserved = 0, focusRequest = 0, attachments = null }: ChatComposerProps): ReactElement {
  const [text, setText] = useState('');
  const field = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const files = attachments?.files ?? [];
  const sketch = files.some((file) => file.name === SKETCH_FILE_NAME);
  const image = files.find((file) => IMAGE.test(file.name) && file.name !== SKETCH_FILE_NAME);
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
            aria-label={chatMessages().removeContext}
            onClick={() => {
              context.onRemove();
              field.current?.focus();
            }}
          >
            ×
          </button>
        </span>
      ) : null}
      {files.length > 0 ? (
        <span className={styles.files}>
          {files.map((file) => (
            <span key={`${file.name}:${file.lastModified}`} className={styles.context}>
              <span className={styles.contextLabel}>{file.name === SKETCH_FILE_NAME ? chatMessages().sketch : file.name}</span>
              <button
                type="button"
                className={styles.remove}
                aria-label={file.name === SKETCH_FILE_NAME ? chatMessages().removeSketch : chatMessages().removeFile(file.name)}
                onClick={() => {
                  attachments!.onRemove(file);
                  field.current?.focus();
                }}
              >
                ×
              </button>
            </span>
          ))}
        </span>
      ) : null}
      {image ? <p className={styles.notice}>{chatMessages().imageNotice(image.name)}</p> : null}
      {sketch ? <p className={styles.notice}>{chatMessages().sketchNotice}</p> : null}
      {sketch && text.trim() === '' ? <p className={styles.notice}>{chatMessages().sketchMissingText}</p> : null}
      <textarea
        ref={field}
        className={styles.field}
        aria-label={chatMessages().message}
        rows={rows}
        autoFocus={autoFocus}
        maxLength={AGENT_USER_MESSAGE_MAX_LENGTH - reserved}
        placeholder={busy || disabled || files.length === 0 ? placeholder : sketch ? chatMessages().describeSketch : chatMessages().describeFiles}
        value={text}
        disabled={disabled}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={handleKeyDown}
      />
      <div className={styles.actions}>
        {attachments ? (
          <>
            <input
              ref={picker}
              type="file"
              hidden
              multiple
              accept={ACCEPTED_FILES}
              data-testid="composer-files"
              onChange={(event) => {
                const chosen = [...(event.target.files ?? [])];
                event.target.value = '';
                if (chosen.length > 0) attachments.onAdd(chosen);
              }}
            />
            <Button variant="ghost" className={styles.attach} disabled={disabled} onClick={() => picker.current?.click()}>
              {chatMessages().attach}
            </Button>
          </>
        ) : null}
        {busy && onStop ? (
          // Distinct keys: reusing the node would let the click on "Detener" submit what is being written.
          <Button key="stop" onClick={onStop}>
            {chatMessages().stop}
          </Button>
        ) : (
          <Button key="send" type="submit" variant="primary" disabled={!canSend}>
            {chatMessages().send}
          </Button>
        )}
      </div>
    </form>
  );
}

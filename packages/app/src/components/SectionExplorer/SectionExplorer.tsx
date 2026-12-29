/**
 * One section of the living document on its own (WO-914, canvas `Construir-Chat-Explorar`): read it large,
 * rewrite it by hand or take it as the context of the next message.
 */
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { MarkdownPreview } from '../MarkdownPreview';
import { Button } from '../Button/Button';
import styles from './SectionExplorer.module.css';

export interface SectionExplorerProps {
  readonly section: { readonly title: string; readonly content: string };
  readonly position: number;
  readonly total: number;
  readonly editable: boolean;
  readonly onClose: () => void;
  readonly onUseAsContext?: () => void;
  /** `opened` is the text the person started from; `false` when it changed meanwhile and nothing was written. */
  readonly onSave: (content: string, opened: string) => boolean;
}

export function SectionExplorer({ section, position, total, editable, onClose, onUseAsContext, onSave }: SectionExplorerProps): ReactElement {
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [draft, setDraft] = useState<{ opened: string; text: string } | null>(null);
  const [refused, setRefused] = useState(false);

  useEffect(() => titleRef.current?.focus(), []);

  function stopEditing(): void {
    setDraft(null);
    setRefused(false);
    titleRef.current?.focus();
  }

  function save({ text, opened }: { text: string; opened: string }): void {
    if (onSave(text, opened)) stopEditing();
    else setRefused(true);
  }

  return (
    <section aria-label={`Sección ${section.title}`} className={styles.explorer}>
      <div className={styles.bar}>
        {/* While writing, leaving goes through Guardar or Cancelar, so a draft is never dropped by accident. */}
        {draft === null ? (
          <Button variant="ghost" size="sm" onClick={onClose}>
            Ver todo el documento
          </Button>
        ) : null}
        <span className="num">
          Sección {position} de {total}
        </span>
      </div>
      <h3 ref={titleRef} tabIndex={-1} className={styles.title}>
        {section.title}
      </h3>
      {draft === null ? (
        <>
          {section.content === '' ? <p className={styles.muted}>Todavía no tiene contenido.</p> : <MarkdownPreview body={section.content} />}
          <div className={styles.actions}>
            {onUseAsContext ? (
              <Button size="sm" onClick={onUseAsContext}>
              Usar como contexto
            </Button>
            ) : null}
            {editable ? (
              <Button size="sm" onClick={() => setDraft({ opened: section.content, text: section.content })}>
                Editar
              </Button>
            ) : null}
          </div>
        </>
      ) : (
        <>
          <textarea className={styles.field} aria-label="Texto de la sección" autoFocus rows={10} value={draft.text} onChange={(event) => setDraft({ ...draft, text: event.target.value })} />
          {refused ? (
            <p role="alert" className={styles.refused}>
              No se guardó: la sección cambió mientras escribías o se perdió la conexión. Copiá tu texto, cancelá y volvé a editarla.
            </p>
          ) : null}
          <div className={styles.actions}>
            <Button size="sm" variant="primary" onClick={() => save(draft)}>
              Guardar
            </Button>
            <Button size="sm" variant="ghost" onClick={stopEditing}>
              Cancelar
            </Button>
          </div>
        </>
      )}
    </section>
  );
}

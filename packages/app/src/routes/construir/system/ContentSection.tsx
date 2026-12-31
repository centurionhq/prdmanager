/**
 * Components, voice and image rules (SDD-153, WO-1018). A component's HTML is untrusted: it is shown as text
 * in a field and rendered only in the isolated frame of the preview origin.
 */
import { useState, type FormEvent, type ReactElement } from 'react';
import type { DesignSystemDocument } from '@prdm/contracts';
import { Button } from '../../../components/Button/Button.js';
import { SelectField } from '../../../components/SelectField/SelectField.js';
import { TextField } from '../../../components/TextField/TextField.js';
import { SystemFrame } from './SystemFrame.js';
import styles from './System.module.css';
import type { SystemStudio } from './use-system-studio.js';
import { systemMessages } from './system.messages.js';

export type ContentKind = 'components' | 'voice' | 'images';

export interface ContentSectionProps {
  readonly studio: SystemStudio;
  readonly id: string;
  readonly version: number;
  readonly document: DesignSystemDocument;
  readonly kind: ContentKind;
  /** Without it the content is only read. Rejects with the message to show. */
  readonly onSave?: (changes: Partial<DesignSystemDocument>) => Promise<void>;
}

function TextEditor({ label, value, mono, onSave, onCancel }: { readonly label: string; readonly value: string; readonly mono?: boolean; readonly onSave: (value: string) => Promise<void>; readonly onCancel: () => void }): ReactElement {
  const [text, setText] = useState(value);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  function submit(event: FormEvent): void {
    event.preventDefault();
    setSaving(true);
    setError(null);
    onSave(text).then(onCancel, (refusal: unknown) => {
      setSaving(false);
      setError(refusal instanceof Error ? refusal.message : String(refusal));
    });
  }

  return (
    <form className={styles.stack} onSubmit={submit}>
      <TextField label={label} multiline rows={8} mono={mono} value={text} onChange={setText} error={error} />
      <div className={styles.actions}>
        <Button type="submit" variant="primary" disabled={saving}>
          {systemMessages().saveVersion}
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          {systemMessages().cancel}
        </Button>
      </div>
    </form>
  );
}

function Prose({ title, value, empty, edit, onSave }: { readonly title: string; readonly value: string; readonly empty: string; readonly edit: string; readonly onSave?: (value: string) => Promise<void> }): ReactElement {
  const [editing, setEditing] = useState(false);
  return (
    <section className={styles.plate} aria-label={title}>
      <h3 className={styles.subtitle}>{title}</h3>
      {editing && onSave ? (
        <TextEditor label={title} value={value} onSave={onSave} onCancel={() => setEditing(false)} />
      ) : (
        <>
          <p className={styles.prose}>{value || empty}</p>
          {onSave ? (
            <Button className={styles.start} onClick={() => setEditing(true)}>
              {edit}
            </Button>
          ) : null}
        </>
      )}
    </section>
  );
}

function Components({ studio, id, version, document, onSave }: Omit<ContentSectionProps, 'kind'>): ReactElement {
  const [editing, setEditing] = useState<string | null>(null);
  const { components } = document;
  const t = systemMessages();
  if (components.length === 0) return <p className={styles.note}>{t.noComponents}</p>;
  const chosen = components.find((component) => component.name === editing);
  return (
    <div className={styles.stack}>
      <SystemFrame studio={studio} id={id} version={version} name={document.name} />
      <p className={styles.note}>{t.sanitized}</p>
      {onSave && chosen ? (
        <div className={styles.stack}>
          <SelectField label={t.component} value={chosen.name} onChange={setEditing} options={components.map((component) => ({ value: component.name, label: component.name }))} />
          <TextEditor
            key={chosen.name}
            label={t.htmlOf(chosen.name)}
            mono
            value={chosen.markup}
            onSave={(markup) => onSave({ components: components.map((component) => (component.name === chosen.name ? { ...component, markup } : component)) })}
            onCancel={() => setEditing(null)}
          />
        </div>
      ) : onSave ? (
        <Button className={styles.start} onClick={() => setEditing(components[0]!.name)}>
          {t.editHtml}
        </Button>
      ) : null}
    </div>
  );
}

export function ContentSection({ kind, ...props }: ContentSectionProps): ReactElement {
  const { document, onSave } = props;
  const t = systemMessages();
  if (kind === 'components') return <Components {...props} />;
  if (kind === 'voice') {
    return <Prose title={t.voice} value={document.voice} empty={t.noVoice} edit={t.editText} onSave={onSave && ((voice) => onSave({ voice }))} />;
  }
  return <Prose title={t.images} value={document.imageRules} empty={t.noImages} edit={t.editRules} onSave={onSave && ((imageRules) => onSave({ imageRules }))} />;
}

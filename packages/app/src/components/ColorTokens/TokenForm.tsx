/** Editing the value of one token: the server's refusal shows by the field and what was written stays. */
import { useState, type FormEvent, type ReactElement } from 'react';
import { Button } from '../Button/Button';
import { TextField } from '../TextField/TextField';
import styles from './ColorTokens.module.css';
import { canvasMessages } from '../canvas.messages.js';
import { commonMessages } from '../common.messages.js';

export interface TokenFieldSpec {
  readonly key: string;
  readonly label: string;
  readonly value: string;
}

export interface TokenFormProps {
  readonly title: string;
  readonly fields: readonly TokenFieldSpec[];
  /** Rejects with the message to show. */
  readonly onSave: (values: Record<string, string>) => Promise<void>;
  readonly onCancel: () => void;
}

export function TokenForm({ title, fields, onSave, onCancel }: TokenFormProps): ReactElement {
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(fields.map((field) => [field.key, field.value])));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  /** The server does not name the field: its refusal goes by the first one that was changed. */
  const changed = fields.findIndex((field) => values[field.key] !== field.value);
  const refusedAt = changed === -1 ? fields.length - 1 : changed;

  function submit(event: FormEvent): void {
    event.preventDefault();
    setSaving(true);
    setError(null);
    onSave(values).then(
      () => setSaving(false),
      (refusal: unknown) => {
        setSaving(false);
        setError(refusal instanceof Error ? refusal.message : String(refusal));
      },
    );
  }

  return (
    <form className={styles.form} aria-label={title} onSubmit={submit}>
      <strong>{title}</strong>
      {fields.map((field, index) => (
        <TextField
          key={field.key}
          label={field.label}
          mono
          value={values[field.key]!}
          onChange={(value) => setValues((previous) => ({ ...previous, [field.key]: value }))}
          error={index === refusedAt ? error : null}
        />
      ))}
      <div className={styles.formActions}>
        <Button type="submit" variant="primary" disabled={saving}>
          {canvasMessages().saveVersion}
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          {commonMessages().cancel}
        </Button>
      </div>
    </form>
  );
}

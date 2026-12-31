/** The small forms that open from the floating bar: a destination, a comment, an image and its description. */
import { useState, type FormEvent, type ReactElement } from 'react';
import { Button } from '../../../components/Button/Button.js';
import { SelectField } from '../../../components/SelectField/SelectField.js';
import { TextField } from '../../../components/TextField/TextField.js';
import styles from './ElementLayer.module.css';
import { elementMessages } from './element.messages.js';

interface Common {
  readonly close: () => void;
}

export interface Destination {
  readonly value: string;
  readonly label: string;
}

/** A destination is a screen or a section of this design: there is no field for an outside address. */
export function LinkPanel({ destinations, current, onApply, onRemove, close }: Common & { readonly destinations: readonly Destination[]; readonly current: string; readonly onApply: (href: string) => void; readonly onRemove: () => void }): ReactElement {
  const [href, setHref] = useState(destinations.some(({ value }) => value === current) ? current : (destinations[0]?.value ?? ''));
  if (destinations.length === 0) return <p className={styles.panelNote}>{elementMessages().noDestinations}</p>;
  function submit(event: FormEvent): void {
    event.preventDefault();
    close();
    onApply(href);
  }
  return (
    <form role="dialog" aria-label={elementMessages().link} className={styles.panel} onSubmit={submit}>
      <SelectField label={elementMessages().destination} value={href} options={destinations.map((option) => ({ ...option }))} onChange={setHref} />
      <div className={styles.panelActions}>
        <Button size="sm" variant="primary" type="submit">
          {elementMessages().addLink}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            close();
            onRemove();
          }}
        >
          {elementMessages().removeLink}
        </Button>
      </div>
    </form>
  );
}

/** One text and a button: a comment, or what an image shows. What was written is kept if it is not saved. */
export function TextPanel({ name, label, action, value, multiline = false, required = false, onApply, close }: Common & { readonly name: string; readonly label: string; readonly action: string; readonly value: string; readonly multiline?: boolean; readonly required?: boolean; readonly onApply: (text: string) => void }): ReactElement {
  const [text, setText] = useState(value);
  function submit(event: FormEvent): void {
    event.preventDefault();
    if (required && text.trim() === '') return;
    close();
    onApply(text.trim());
  }
  return (
    <form role="dialog" aria-label={name} className={styles.panel} onSubmit={submit}>
      <TextField label={label} value={text} onChange={setText} multiline={multiline} rows={multiline ? 3 : undefined} />
      <Button size="sm" variant="primary" type="submit" disabled={required && text.trim() === ''}>
        {action}
      </Button>
    </form>
  );
}

/** What fits inside the address of an image once it is written as data. */
const IMAGE_MAX_BYTES = 500_000;
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif'];

export function ImagePanel({ onApply, close }: Common & { readonly onApply: (src: string) => void }): ReactElement {
  const [problem, setProblem] = useState<string | null>(null);
  function read(file: File | undefined): void {
    if (!file) return;
    if (!IMAGE_TYPES.includes(file.type)) return setProblem(elementMessages().pickImage);
    if (file.size > IMAGE_MAX_BYTES) return setProblem(elementMessages().imageTooBig);
    const reader = new FileReader();
    reader.onload = () => {
      close();
      onApply(String(reader.result));
    };
    reader.onerror = () => setProblem(elementMessages().fileFailed);
    reader.readAsDataURL(file);
  }
  return (
    <div role="dialog" aria-label={elementMessages().replaceImage} className={styles.panel}>
      <label className={styles.panelNote}>
        {elementMessages().newImage}
        <input type="file" accept={IMAGE_TYPES.join(',')} onChange={(event) => read(event.target.files?.[0])} />
      </label>
      {problem !== null ? (
        <p role="alert" className={styles.panelNote}>
          {problem}
        </p>
      ) : null}
    </div>
  );
}

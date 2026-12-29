/** A labelled file picker. What is chosen is untrusted: the server decides what it accepts. */
import { useId, type ReactElement } from 'react';
import styles from './FileField.module.css';

export interface FileFieldProps {
  readonly label: string;
  readonly accept: string;
  readonly multiple?: boolean;
  readonly onFiles: (files: File[]) => void;
}

export function FileField({ label, accept, multiple = false, onFiles }: FileFieldProps): ReactElement {
  const id = useId();
  return (
    <div className={styles.field}>
      <label htmlFor={id} className={styles.label}>
        {label}
      </label>
      <input id={id} type="file" className={styles.input} accept={accept} multiple={multiple} onChange={(event) => onFiles([...(event.target.files ?? [])])} />
    </div>
  );
}

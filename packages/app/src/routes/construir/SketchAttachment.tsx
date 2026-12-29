/** «Boceto» by the message field (SDD-156): what is drawn is attached as a file; the message describes it. */
import { useState, type ReactElement } from 'react';
import { Button, SketchPad } from '../../components/index.js';
import { SKETCH_FILE_NAME } from '../../components/SketchPad/SketchPad.js';
import styles from './SketchAttachment.module.css';

export function SketchAttachment({ onAttach }: { readonly onAttach: (file: File) => void }): ReactElement {
  const [open, setOpen] = useState(false);
  return (
    <div className={styles.sketch}>
      <Button variant="ghost" size="sm" className={styles.toggle} aria-expanded={open} onClick={() => setOpen(!open)}>
        Boceto
      </Button>
      {open ? (
        <SketchPad
          onClose={() => setOpen(false)}
          onAttach={(svg) => {
            onAttach(new File([svg], SKETCH_FILE_NAME, { type: 'image/svg+xml' }));
            setOpen(false);
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * The column beside the canvas with the properties of what is picked (SDD-142 F3-06, WO-952, canvas
 * `Construir-Lienzo-Editar` and `-Edicion*`): a title and what it holds. At 375 px it is a sheet over the lower
 * part of the board, with «Cerrar».
 */
import type { ReactElement, ReactNode } from 'react';
import { Button } from '../Button/Button';
import styles from './Inspector.module.css';
import { canvasMessages } from '../canvas.messages.js';
import { commonMessages } from '../common.messages.js';

export interface InspectorProps {
  readonly title: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
  /** What the column is called, when it is not the adjustments. */
  readonly label?: string;
  /** The layers go on the other side of the canvas. */
  readonly side?: 'left';
}

export function Inspector({ title, onClose, children, label, side }: InspectorProps): ReactElement {
  return (
    <aside aria-label={label ?? canvasMessages().settingsOf(title)} className={side ? `${styles.inspector} ${styles.left}` : styles.inspector}>
      <div className={styles.head}>
        <h3 className={styles.title}>{title}</h3>
        <Button size="sm" variant="ghost" className={styles.close} onClick={onClose}>
          {commonMessages().close}
        </Button>
      </div>
      <div className={styles.body}>{children}</div>
    </aside>
  );
}

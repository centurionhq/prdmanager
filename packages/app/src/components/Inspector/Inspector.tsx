/**
 * The column beside the canvas with the properties of what is picked (SDD-142 F3-06, WO-952, canvas
 * `Construir-Lienzo-Editar` and `-Edicion*`): a title and what it holds. At 375 px it is a sheet over the lower
 * part of the board, with «Cerrar».
 */
import type { ReactElement, ReactNode } from 'react';
import { Button } from '../Button/Button';
import styles from './Inspector.module.css';

export interface InspectorProps {
  readonly title: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

export function Inspector({ title, onClose, children }: InspectorProps): ReactElement {
  return (
    <aside aria-label={`Ajustes: ${title}`} className={styles.inspector}>
      <div className={styles.head}>
        <h3 className={styles.title}>{title}</h3>
        <Button size="sm" variant="ghost" className={styles.close} onClick={onClose}>
          Cerrar
        </Button>
      </div>
      <div className={styles.body}>{children}</div>
    </aside>
  );
}

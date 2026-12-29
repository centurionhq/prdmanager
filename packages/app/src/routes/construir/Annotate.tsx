/**
 * The column of the «Anotar» mode (SDD-142 F3-16, WO-962): the tool in hand and the very text that will travel
 * with the next message.
 */
import type { ReactElement } from 'react';
import { Button } from '../../components/Button/Button.js';
import { Inspector } from '../../components/Inspector/Inspector.js';
import { ToggleChips } from '../../components/ToggleChips/ToggleChips.js';
import { describeMarks, type Mark, type MarkTool } from './annotations.js';
import styles from './DesignPanel.module.css';

const TOOLS: readonly { readonly value: MarkTool; readonly label: string }[] = [
  { value: 'rect', label: 'Recuadro' },
  { value: 'arrow', label: 'Flecha' },
  { value: 'text', label: 'Texto' },
];

export interface AnnotateProps {
  readonly marks: readonly Mark[];
  readonly tool: MarkTool;
  readonly onTool: (tool: MarkTool) => void;
  readonly onClear: () => void;
  readonly onClose: () => void;
  /** Whether there is a screen to mark on. */
  readonly ready: boolean;
}

export function Annotate({ marks, tool, onTool, onClear, onClose, ready }: AnnotateProps): ReactElement {
  return (
    <Inspector title={`Anotaciones · ${marks.length}`} label="Anotaciones" onClose={onClose}>
      <ToggleChips radio label="Herramienta" options={TOOLS} value={tool} onChange={(next) => next && onTool(next)} />
      {ready ? null : <p>Elegí una pantalla para marcar encima.</p>}
      <h3>Lo que se envía</h3>
      <span>El agente no ve imágenes: recibe texto con los elementos marcados. Al enviar se adjunta además una captura con las marcas, para las personas.</span>
      {marks.length > 0 ? (
        <>
          <pre className={styles.sent}>{describeMarks(marks)}</pre>
          <Button size="sm" onClick={onClear}>
            Borrar marcas
          </Button>
        </>
      ) : null}
    </Inspector>
  );
}

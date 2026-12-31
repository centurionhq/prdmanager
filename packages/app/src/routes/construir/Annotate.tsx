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
import { designMessages } from './design.messages.js';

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
  const t = designMessages();
  const tools: readonly { readonly value: MarkTool; readonly label: string }[] = [
    { value: 'rect', label: t.markRect },
    { value: 'arrow', label: t.markArrow },
    { value: 'text', label: t.markText },
  ];
  return (
    <Inspector title={t.annotationsCount(marks.length)} label={t.annotations} onClose={onClose}>
      <ToggleChips radio label={t.tool} options={tools} value={tool} onChange={(next) => next && onTool(next)} />
      {ready ? null : <p>{t.pickScreen}</p>}
      <h3>{t.whatIsSent}</h3>
      <span>{t.sentNote}</span>
      {marks.length > 0 ? (
        <>
          <pre className={styles.sent}>{describeMarks(marks)}</pre>
          <Button size="sm" onClick={onClear}>
            {t.clearMarks}
          </Button>
        </>
      ) : null}
    </Inspector>
  );
}

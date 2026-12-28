/**
 * The «Diseño» tab (WO-1134, SDD-160): every screen of every design of the conversation on one board, with the
 * ones still being generated in their place. Which screen is chosen, and which element of it, belongs to the
 * page: it is what the next message is about.
 */
import { useState, type ReactElement } from 'react';
import { isDesignJobFinished, type DesignProject } from '@prdm/contracts';
import type { DesignJobView } from '../../api/design.js';
import { Button, DesignBoard, type SelectedElement } from '../../components/index.js';
import { frameKey } from '../../components/DesignBoard/board-layout.js';
import styles from './CanvasTabs.module.css';
import { useBoardFrames } from './use-board-frames.js';

export interface BoardSelection {
  readonly designId: string;
  readonly path: string;
  readonly element: SelectedElement | null;
}

export interface DesignTabProps {
  readonly orgSlug: string;
  readonly projectSlug: string;
  readonly designs: readonly DesignProject[];
  readonly jobs: readonly DesignJobView[];
  readonly selection: BoardSelection | null;
  readonly onSelection: (selection: BoardSelection | null) => void;
  /** Takes the board to a screen chosen elsewhere; `at` tells one request from the next. */
  readonly goTo: { readonly key: string; readonly at: number } | null;
  readonly onGoTo: (key: string) => void;
}

/** A path has no `:`, so the first one ends the design's id. */
function selectionOf(key: string): BoardSelection {
  const colon = key.indexOf(':');
  return { designId: key.slice(0, colon), path: key.slice(colon + 1), element: null };
}

export function DesignTab({ orgSlug, projectSlug, designs, jobs, selection, onSelection, goTo, onGoTo }: DesignTabProps): ReactElement {
  const [live, setLive] = useState<readonly string[]>([]);
  // Oldest first: a design that changes must not move the others, which would reload their frames.
  const ordered = [...designs].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const frames = useBoardFrames(orgSlug, projectSlug, ordered, live);
  const active = selection ? frameKey(selection.designId, selection.path) : null;

  return (
    <>
      {frames.error !== null ? (
        <p role="alert" className={styles.note}>
          No pudimos cargar las pantallas: {frames.error}{' '}
          <Button size="sm" variant="ghost" onClick={frames.reload}>
            Volver a cargar
          </Button>
        </p>
      ) : null}
      <DesignBoard
        designs={frames.designs.map((design) => ({ ...design, generating: jobs.some((job) => job.designId === design.id && !isDesignJobFinished(job.status)) }))}
        active={active}
        onActive={(key) => {
          if (key === null) onSelection(null);
          else if (key !== active) onSelection(selectionOf(key));
        }}
        highlight={selection?.element?.elementId ?? null}
        goTo={goTo}
        onLive={setLive}
        onRetry={frames.retry}
        onSelectElement={(designId, path, element) => onSelection({ designId, path, element })}
        onNavigate={(designId, path) => {
          const key = frameKey(designId, path);
          onSelection(selectionOf(key));
          onGoTo(key);
        }}
      />
    </>
  );
}

/**
 * What is done with the chosen slide (SDD-154 F5-23, canvas `Construir-Deck`): move it up or down, duplicate
 * it, delete it. Each one is a revision the person undoes like any other change.
 */
import { useRef, useState, type ReactElement } from 'react';
import type { DeckOperation } from '@prdm/contracts';
import { editSlides } from '../../../api/design.js';
import { errorMessage } from '../../../api/error-message.js';
import { Button } from '../../../components/Button/Button.js';
import type { Slide } from './deck-source.js';
import { deckMessages } from './deck.messages.js';

export interface SlideChange {
  readonly designId: string;
  readonly revision: number;
  readonly kind: DeckOperation['kind'];
  readonly slide: { readonly id: string; readonly number: number; readonly title: string };
}

export interface SlideEdit {
  readonly busy: boolean;
  readonly error: string | null;
  run(design: { readonly id: string; readonly revision: number }, operation: DeckOperation): void;
}

export function useSlideEdit(orgSlug: string, projectSlug: string, { onDone, onFailed }: { readonly onDone: (change: SlideChange) => void; readonly onFailed: () => void }): SlideEdit {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  /** The revision each change left: the list of designs takes a moment to say so. */
  const made = useRef(new Map<string, number>());

  const run: SlideEdit['run'] = (design, operation) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    const expectedRevision = Math.max(design.revision, made.current.get(design.id) ?? 0);
    editSlides(orgSlug, projectSlug, design.id, { expectedRevision, operation })
      .then(
        ({ revision, slide }) => {
          made.current.set(design.id, revision);
          onDone({ designId: design.id, revision, kind: operation.kind, slide });
        },
        (failure: unknown) => {
          setError(errorMessage(failure));
          onFailed();
        },
      )
      .finally(() => {
        inFlight.current = false;
        setBusy(false);
      });
  };
  return { busy, error, run };
}

export interface DeckEditProps {
  readonly slide: Slide;
  readonly total: number;
  readonly busy: boolean;
  readonly onRun: (operation: DeckOperation) => void;
}

export function DeckEdit({ slide, total, busy, onRun }: DeckEditProps): ReactElement {
  const t = deckMessages();
  const move = (to: number): void => onRun({ kind: 'move', slideId: slide.id, to });
  return (
    <>
      <Button size="sm" disabled={busy || slide.number === 1} onClick={() => move(slide.number - 1)}>
        {t.up}
      </Button>
      <Button size="sm" disabled={busy || slide.number >= total} onClick={() => move(slide.number + 1)}>
        {t.down}
      </Button>
      <Button size="sm" disabled={busy} onClick={() => onRun({ kind: 'duplicate', slideId: slide.id })}>
        {t.duplicate}
      </Button>
      <Button size="sm" variant="destructive" disabled={busy || total === 1} onClick={() => onRun({ kind: 'delete', slideId: slide.id })}>
        {t.delete}
      </Button>
    </>
  );
}

/**
 * Undo and redo of the chosen design (WO-1136, SDD-160). Each step is made against the revision the person was
 * looking at; a refusal names the design, says why and reads it again.
 */
import { useRef, useState } from 'react';
import type { DesignProject } from '@prdm/contracts';
import { ApiClientError } from '../../api/api-client-error.js';
import { getDesign, stepDesign } from '../../api/design.js';
import { errorMessage } from '../../api/error-message.js';

export type StepDirection = 'undo' | 'redo';

export interface StepNotice {
  readonly designId: string;
  readonly text: string;
}

const WORDS: Record<StepDirection, { readonly to: string; readonly refused: string }> = {
  undo: { to: 'deshacer', refused: 'no se deshizo nada' },
  redo: { to: 'rehacer', refused: 'no se rehizo nada' },
};

export interface DesignSteps {
  readonly pending: boolean;
  readonly notice: StepNotice | null;
  readonly step: (design: DesignProject, direction: StepDirection) => void;
  /** A revision written by hand from the board: the next step is made against it. */
  readonly note: (designId: string, revision: number) => void;
}

export function useDesignSteps(orgSlug: string, projectSlug: string, onChanged: () => void): DesignSteps {
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<StepNotice | null>(null);
  const inFlight = useRef(false);
  /** The revision each step left: the list of designs takes a moment to say so. */
  const made = useRef(new Map<string, number>());

  async function reason(design: DesignProject, direction: StepDirection, sent: number, error: unknown): Promise<string> {
    if (!(error instanceof ApiClientError) || error.status !== 409) return errorMessage(error);
    if (error.code === 'element_locked') return `En «${design.title}» hay un elemento bloqueado que eso cambiaría, así que ${WORDS[direction].refused}.`;
    // The same answer for «it moved on» and «there is nothing further»: the revision tells them apart.
    const { design: now } = await getDesign(orgSlug, projectSlug, design.id);
    return now.revision === sent
      ? `No hay nada para ${WORDS[direction].to} en «${design.title}».`
      : `«${design.title}» cambió mientras tanto y ${WORDS[direction].refused}. Ya lo volvimos a leer.`;
  }

  function step(design: DesignProject, direction: StepDirection): void {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setNotice(null);
    const sent = Math.max(design.revision, made.current.get(design.id) ?? 0);
    stepDesign(orgSlug, projectSlug, design.id, direction, sent)
      .then(
        ({ revision }) => {
          made.current.set(design.id, revision);
        },
        async (error: unknown) => {
          const text = await reason(design, direction, sent, error).catch(errorMessage);
          setNotice({ designId: design.id, text });
        },
      )
      .finally(() => {
        inFlight.current = false;
        setPending(false);
        onChanged();
      });
  }

  function note(designId: string, revision: number): void {
    made.current.set(designId, revision);
    setNotice(null);
  }

  return { pending, notice, step, note };
}

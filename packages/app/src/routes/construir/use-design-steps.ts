/**
 * Undo and redo of the chosen design (WO-1136, SDD-160). Each step is made against the revision the person was
 * looking at; a refusal names the design, says why and reads it again.
 */
import { useRef, useState } from 'react';
import type { DesignProject } from '@prdm/contracts';
import { ApiClientError } from '../../api/api-client-error.js';
import { getDesign, stepDesign } from '../../api/design.js';
import { errorMessage } from '../../api/error-message.js';
import { designMessages } from './design.messages.js';

export type StepDirection = 'undo' | 'redo';

export interface StepNotice {
  readonly designId: string;
  readonly text: string;
}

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
    if (error.code === 'element_locked') return designMessages().stepLocked(design.title, direction);
    // The same answer for «it moved on» and «there is nothing further»: the revision tells them apart.
    const { design: now } = await getDesign(orgSlug, projectSlug, design.id);
    const t = designMessages();
    return now.revision === sent ? t.nothingToStep(design.title, direction) : t.stepMovedOn(design.title, direction);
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

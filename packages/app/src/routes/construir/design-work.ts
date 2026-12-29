/**
 * What the current turn is doing to a design (SDD-161, SDD-162), as a pure function of its events: the chat
 * and the canvas both draw from it. It only lives while the turn and its result are news.
 */
import type { ConstruirDesignEdit, ConstruirDesignProgress } from '@prdm/contracts';

export interface DesignWork {
  readonly designId: string;
  readonly screens: readonly string[];
  /** `null` for a change of the whole design, such as a shared style. */
  readonly elementId: string | null;
  readonly status: ConstruirDesignProgress['status'];
  /** The revision the change made, once there is one. */
  readonly revision: number | null;
  /** The shared styles a change of the whole design gave a new value. */
  readonly variables?: readonly string[];
}

export function progressed(work: DesignWork | null, { designId, screens, elementId, status }: ConstruirDesignProgress): DesignWork {
  const revision = status !== 'working' && work?.designId === designId ? work.revision : null;
  return { designId, screens, elementId: elementId ?? null, status, revision };
}

export function edited({ designId, screens, element, revision, variables }: ConstruirDesignEdit): DesignWork {
  return { designId, screens, elementId: element?.elementId ?? null, status: 'done', revision, variables: variables.map((variable) => variable.name) };
}

/** A turn cut short never hears how the change ended. */
export function interrupted(work: DesignWork | null, status: 'stopped' | 'failed'): DesignWork | null {
  return work?.status === 'working' ? { ...work, status } : work;
}

/** Adds the changes the server has and the turn did not get to stream. */
export function withEdits(edits: readonly ConstruirDesignEdit[], read: readonly ConstruirDesignEdit[]): readonly ConstruirDesignEdit[] {
  const known = new Set(edits.map((edit) => `${edit.designId}:${edit.revision}`));
  const news = read.filter((edit) => !known.has(`${edit.designId}:${edit.revision}`));
  return news.length === 0 ? edits : [...edits, ...news];
}

export interface ElementName {
  /** «el botón», «la imagen». */
  readonly the: string;
  /** «este botón», «esta imagen». */
  readonly this: string;
}

const FEMININE = new Set(['imagen', 'lista', 'tabla']);

/** From the label of the picked element, as `selectedElement` makes it: its kind and what it says. */
export function elementName(label: string | undefined): ElementName {
  const kind = label?.split(' «')[0];
  if (!kind || kind.startsWith('elemento ')) return { the: 'el elemento', this: 'este elemento' };
  return FEMININE.has(kind) ? { the: `la ${kind}`, this: `esta ${kind}` } : { the: `el ${kind}`, this: `este ${kind}` };
}

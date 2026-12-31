/**
 * What the current turn is doing to a design (SDD-161, SDD-162), as a pure function of its events: the chat
 * and the canvas both draw from it. It only lives while the turn and its result are news.
 */
import type { ConstruirDesignEdit, ConstruirDesignProgress } from '@prdm/contracts';
import { canvasMessages } from '../../components/canvas.messages.js';
import { selectedElement } from '../../components/DesignPreview/preview-protocol.js';
import { designMessages } from './design.messages.js';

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

export type ElementNoun = 'element' | 'link' | 'button' | 'title' | 'image' | 'text' | 'item' | 'list' | 'table';

/** One tag of each kind the frame's labels tell apart. */
const TAG_OF: Readonly<Record<Exclude<ElementNoun, 'element'>, string>> = { link: 'a', button: 'button', title: 'h1', image: 'img', text: 'p', item: 'li', list: 'ul', table: 'table' };

/** From the label of the picked element, as `selectedElement` makes it: its kind and what it says. */
export function elementNoun(label: string | undefined): ElementNoun {
  const found = Object.entries(TAG_OF).find(([, tag]) => {
    const word = selectedElement({ type: 'select', elementId: 'kind', tag, text: '', session: '' }).label;
    // How a label that quotes words starts, which each language punctuates its own way.
    const quoting = canvasMessages().quotedElement(word, '').slice(0, -1);
    return label === word || (label?.startsWith(quoting) ?? false);
  });
  return (found?.[0] as ElementNoun | undefined) ?? 'element';
}

export const elementName = (label: string | undefined): ElementName => designMessages().nouns[elementNoun(label)];

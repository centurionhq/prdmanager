/**
 * A screen of a design, or one of its elements, as context of the next message (WO-942, WO-1137): design and
 * screen, because two screens can have the same element ids. It travels inside the message
 * text, which the history shows, and as the ids of the `target` field, which the server checks (SDD-161).
 */
import type { ConstruirTarget } from '@prdm/contracts';

export interface DesignContext {
  readonly designId: string;
  readonly title: string;
  readonly path: string;
  readonly element: { readonly elementId: string; readonly label: string } | null;
}

/**
 * Titles and element labels come from the design, which is untrusted: nothing that can close the context line,
 * and no `·`, which is what separates the screen's name from the title.
 */
function plain(text: string): string {
  return text.replace(/[[\]«»·\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
}

export function contextLabel({ title, path, element }: DesignContext): string {
  return `Diseño: ${plain(title)} · ${plain(path)}${element ? ` · ${plain(element.label)}` : ''}`;
}

/** The server fences exactly this shape as data (WO-1119): the screen travels inside the quoted name. */
export function contextSuffix({ title, path, element }: DesignContext): string {
  const about = element ? `, elemento ${element.elementId}: ${plain(element.label)}` : '';
  return `\n\n[Sobre el diseño «${plain(title)} · pantalla ${plain(path)}»${about}]`;
}

/** What the message points at: the element, or the whole design when none is picked. */
export function contextTarget({ designId, path, element }: DesignContext): ConstruirTarget {
  return element ? { designId, path, elementId: element.elementId } : { designId };
}

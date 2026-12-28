/**
 * The design, or one of its elements, as context of the next message (WO-942). It travels inside the message
 * text: the send contract has no field for it, and a server that does not know one would drop it unseen.
 */
export interface DesignContext {
  readonly title: string;
  readonly element: { readonly elementId: string; readonly label: string } | null;
}

/** Titles and element labels come from the design, which is untrusted: nothing that can close the context line. */
function plain(text: string): string {
  return text.replace(/[[\]«»\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
}

export function contextLabel({ title, element }: DesignContext): string {
  return `Diseño: ${plain(title)}${element ? ` · ${plain(element.label)}` : ''}`;
}

export function contextSuffix({ title, element }: DesignContext): string {
  const about = element ? `, elemento ${element.elementId}: ${plain(element.label)}` : '';
  return `\n\n[Sobre el diseño «${plain(title)}»${about}]`;
}

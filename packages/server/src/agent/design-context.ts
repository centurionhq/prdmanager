/**
 * The design the person is talking about travels at the end of their message (WO-942). Its title and element
 * label come from the design, which the model wrote and may carry text posing as an order: the model reads
 * them fenced as data (SDD-159). What is stored and shown stays as it was sent.
 */
import { createHash } from 'node:crypto';
import { fenceUntrustedContent } from './fence.js';

/** As `contextSuffix` in the app writes it, which takes brackets, quotes and line breaks out of both texts. */
const SUFFIX = /\n\n\[Sobre el diseño «([^«»\n]*)»(?:, elemento ([A-Za-z0-9_-]{1,64}): ([^[\]«»\n]*))?\]$/;

export function fenceDesignContext(message: string): string {
  const found = SUFFIX.exec(message);
  if (!found) return message;
  const [suffix, title, elementId, label] = found;
  const about = JSON.stringify({ title, elementId, label });
  // From the content, not random: the same message is replayed on later turns and must not break the
  // provider's cached prefix. Its `<` and `>` are escaped, so no content can close the block.
  const tag = `design_context_${createHash('sha256').update(about).digest('hex').slice(0, 8)}`;
  return `${message.slice(0, -suffix.length)}\n\nAbout this design and element:\n${fenceUntrustedContent('design_context', about, tag)}`;
}

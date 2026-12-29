/**
 * A design system from what was imported of a site or a repository (SDD-155, R10.5; WO-1086). It reads nothing
 * from the network itself: what arrives here was already fetched through the single egress and cleaned. The
 * tokens pass the same grammar as those of uploaded files, and the prose loses addresses and markup.
 */
import type { DesignSystemDocument } from '@prdm/contracts';
import { documentFromFiles, type UploadedFile } from '../design/system-from-files.js';
import { ValidationError } from '../errors.js';
import type { ImportedDesign } from './imported.js';

const STYLE_ELEMENT = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;

/** A screen brings its styles inside; the other files are read as they are. */
function readable({ path, content }: ImportedDesign['files'][number]): UploadedFile[] {
  if (!path.endsWith('.html')) return [{ name: path, content }];
  const styles = [...content.matchAll(STYLE_ELEMENT)].map((match) => match[1]!);
  return styles.length > 0 ? [{ name: `${path}.css`, content: styles.join('\n') }] : [];
}

const isEmpty = ({ tokens, rules, voice }: DesignSystemDocument): boolean =>
  rules === '' && voice === '' && [tokens.color.light, tokens.color.dark, tokens.typography, tokens.spacing, tokens.radius, tokens.shadow].every((group) => Object.keys(group).length === 0);

const NOTHING = 'Ahí no encontré tokens (variables CSS o JSON de tokens) ni un DESIGN.md que pueda leer, así que no se creó nada.';

export function designSystemFromImport(name: string, imported: ImportedDesign): { document: DesignSystemDocument; unrecognized: string[] } {
  const files = imported.files.flatMap(readable);
  if (files.length === 0) throw new ValidationError(NOTHING);
  const read = documentFromFiles(name, files);
  if (isEmpty(read.document)) throw new ValidationError(NOTHING);
  return read;
}

/**
 * A design system as a file to download and bring back (SDD-153, WO-1011). The archive is untrusted: only
 * the names this format has are accepted, so no path can lead anywhere, and every size is checked before it
 * is inflated into a buffer of that size.
 */
import { DESIGN_SYSTEM_LIMITS, type DesignSystemDocument } from '@prdm/contracts';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { z } from 'zod';
import { ValidationError } from '../errors.js';
import { tokensToCss, tokensToJson } from './token-export.js';

export const MAX_ARCHIVE_BYTES = 1024 * 1024;
const MAX_ENTRY_BYTES = 3 * DESIGN_SYSTEM_LIMITS.components * DESIGN_SYSTEM_LIMITS.markupChars;

const FORMAT = 'centurion.design-system';
const DOCUMENT = 'design-system.json';
/** The other two are for whoever uses the tokens elsewhere; the document is what comes back. */
const NAMES: ReadonlySet<string> = new Set([DOCUMENT, 'tokens.json', 'tokens.css']);
const fileSchema = z.strictObject({ format: z.literal(FORMAT), version: z.literal(1), document: z.unknown() });

export function packSystem(document: DesignSystemDocument): Uint8Array {
  return zipSync({
    [DOCUMENT]: strToU8(`${JSON.stringify({ format: FORMAT, version: 1, document }, null, 2)}\n`),
    'tokens.json': strToU8(tokensToJson(document.tokens)),
    'tokens.css': strToU8(tokensToCss(document.tokens)),
  });
}

/** The document of an archive, still to be validated. */
export function unpackSystem(archive: Uint8Array): unknown {
  if (archive.length > MAX_ARCHIVE_BYTES) throw new ValidationError('the archive is too large');
  const seen = new Set<string>();
  try {
    const files = unzipSync(archive, {
      filter: ({ name, originalSize }) => {
        if (!NAMES.has(name) || seen.has(name)) throw new ValidationError('the archive has a file that is not part of a design system');
        if (originalSize > MAX_ENTRY_BYTES) throw new ValidationError('the archive has a file that is too large');
        seen.add(name);
        return name === DOCUMENT;
      },
    });
    const content = files[DOCUMENT];
    if (!content) throw new ValidationError(`the archive has no ${DOCUMENT}`);
    return fileSchema.parse(JSON.parse(strFromU8(content))).document;
  } catch (error: unknown) {
    if (error instanceof ValidationError) throw error;
    throw new ValidationError('not a design system archive');
  }
}

/** What the operations over a design's source refuse, and how they say it (SDD-142, SDD-161). */
import { isDesignStyleValue } from '@prdm/contracts';

export type SourcePatchErrorCode =
  | 'element_not_found'
  | 'ambiguous_id'
  | 'wrong_element'
  | 'nested_markup'
  | 'invalid_value'
  | 'invalid_attribute'
  | 'root_element'
  | 'last_element'
  | 'invalid_target'
  | 'invalid_replacement'
  | 'unsafe_source'
  | 'too_complex';

export class SourcePatchError extends Error {
  constructor(
    public readonly code: SourcePatchErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'SourcePatchError';
  }
}

export const refuse = (code: SourcePatchErrorCode, message: string): never => {
  throw new SourcePatchError(code, message);
};

const IMAGE_DATA = /^data:image\/(png|jpeg|gif|webp|avif|svg\+xml)[;,]/i;

export function assertText(value: string): void {
  if (value.includes('\0') || /\p{Surrogate}/u.test(value)) refuse('invalid_value', 'the text must be well-formed and without NUL characters');
}

/** A place inside the design: a fragment, or a relative path. Images may also carry their own data. */
export function assertUrl(url: string, { image }: { image: boolean }): void {
  const inside = url !== '' && !/[\u0000- \\]/.test(url) && !url.startsWith('/') && !url.includes(':');
  if (!inside && !(image && IMAGE_DATA.test(url) && !/[\u0000-\u001f]/.test(url))) refuse('invalid_value', 'it can only point inside the design');
}

/** A drawing's attribute that paints from elsewhere, or could once CSS has read its escapes. */
export const OUTSIDE_PAINT = /url\s*\((?!\s*["']?#)|\\|\/\*|(?:image|image-set|src)\s*\(/i;

export function assertStyleValue(value: string): void {
  if (!isDesignStyleValue(value)) refuse('invalid_value', 'not a single CSS value');
}

export function declarations(style: string): string[] {
  const found: string[] = [];
  let current = '';
  let depth = 0;
  let quote = '';
  for (const character of style) {
    if (quote) {
      if (character === quote) quote = '';
    } else if (character === '"' || character === "'") quote = character;
    else if (character === '(') depth += 1;
    else if (character === ')') depth -= 1;
    else if (character === ';' && depth <= 0) {
      found.push(current);
      current = '';
      continue;
    }
    current += character;
  }
  // Whatever is added after an open string, function or comment would be swallowed by it.
  const comment = style.lastIndexOf('/*');
  if (quote || depth !== 0 || (comment !== -1 && style.indexOf('*/', comment + 2) === -1)) refuse('unsafe_source', 'the style it has is left open; edit the source instead');
  return [...found, current].map((declaration) => declaration.trim()).filter(Boolean);
}

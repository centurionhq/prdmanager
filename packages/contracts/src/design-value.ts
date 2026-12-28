/**
 * What a CSS value of an element may be (SDD-142, SDD-161 D4): one grammar for what the server writes into a
 * design and for what the app previews in its frame.
 */

/** A value that stays one declaration: nothing that ends it, opens another, or fetches. */
export function isDesignStyleValue(value: string): boolean {
  let depth = 0;
  let quote = '';
  for (const character of value) {
    if (quote) {
      if (character === quote) quote = '';
    } else if (character === '"' || character === "'") quote = character;
    else if (character === '(') depth += 1;
    else if (character === ')') depth -= 1;
    if (depth < 0) break;
  }
  return !quote && depth === 0 && !/[;{}<>\\@\u0000-\u001f]|\/\*|(url|expression|image|image-set|src)\s*\(/i.test(value);
}

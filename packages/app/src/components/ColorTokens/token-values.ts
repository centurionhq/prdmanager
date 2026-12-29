/**
 * A token of a design system as something the app can paint. The value is untrusted: only what the closed
 * grammar accepts reaches a style, and its variables are read from the system itself, never from Centurion's.
 */
import { isTokenValue, type TokenKind } from '@prdm/contracts';

export type TokenGroup = Readonly<Record<string, string>>;

const VARIABLE = /var\((--[a-z][a-z0-9-]{0,63})\)/g;
const MAX_HOPS = 8;

export function resolveToken(kind: TokenKind, value: string | undefined, group: TokenGroup): string | null {
  let current = value;
  for (let hop = 0; current !== undefined && hop < MAX_HOPS; hop += 1) {
    if (current.length > 400) return null;
    if (!current.includes('var(')) return isTokenValue(kind, current) ? current : null;
    let missing = false;
    current = current.replace(VARIABLE, (_, name: string) => {
      const found = Object.hasOwn(group, name) ? group[name]! : null;
      if (found === null) missing = true;
      return found ?? '';
    });
    if (missing) return null;
  }
  return null;
}

export const tokenLabel = (name: string): string => name.replace(/^--/, '');

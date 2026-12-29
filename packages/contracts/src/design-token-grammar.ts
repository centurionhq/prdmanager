/**
 * What the value of a design token may be, per kind (PRD-046 R10, SDD-153, WO-1002). Tokens end up inside the
 * CSS of the preview, so this is an allow list: only the forms below, never a string checked for bad parts.
 */
export type TokenKind = 'color' | 'typography' | 'spacing' | 'radius' | 'shadow';

/** How deep functions may nest. */
const MAX_DEPTH = 4;
const NUMBER = /^-?(?:\d{1,6}(?:\.\d{1,6})?|\.\d{1,6})$/;
const LENGTH = /^-?(?:\d{1,6}(?:\.\d{1,6})?|\.\d{1,6})(?:px|rem|em|%|vw|vh|ch)$/;
const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const NAMED_COLOR = /^(?:transparent|currentcolor|black|white|gray|grey|silver|red|green|blue|yellow|orange|navy|purple|teal|maroon)$/i;
const VARIABLE = /^var\(--[a-z][a-z0-9-]{0,63}\)$/;
const FAMILY = /^(?:-?[A-Za-z][A-Za-z0-9-]*(?: [A-Za-z0-9-]+)*|"[A-Za-z0-9 _-]{1,60}"|'[A-Za-z0-9 _-]{1,60}')$/;
const FUNCTION = /^([a-z-]+)\(([^]*)\)$/;

/** Splits at the top level only; `null` when the parentheses or quotes do not balance. */
function split(value: string, separator: ',' | ' '): string[] | null {
  const parts: string[] = [];
  let depth = 0;
  let quote = '';
  let current = '';
  for (const char of value) {
    if (quote) {
      if (char === quote) quote = '';
    } else if (char === '"' || char === "'") quote = char;
    else if (char === '(') depth += 1;
    else if (char === ')') depth -= 1;
    else if (char === separator && depth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    if (depth < 0 || depth > MAX_DEPTH) return null;
    current += char;
  }
  if (depth !== 0 || quote) return null;
  parts.push(current);
  const trimmed = parts.map((part) => part.trim());
  return separator === ' ' ? trimmed.filter((part) => part !== '') : trimmed;
}

const all = (parts: string[] | null, accepts: (part: string) => boolean): boolean => parts !== null && parts.length > 0 && parts.every(accepts);

function isColor(value: string): boolean {
  if (HEX.test(value) || NAMED_COLOR.test(value) || VARIABLE.test(value)) return true;
  const call = FUNCTION.exec(value);
  if (!call) return false;
  const [, name, body] = call as unknown as [string, string, string];
  if (/^(?:rgba?|hsla?|oklch|oklab)$/.test(name)) return /^[\d\s.,%/-]{1,80}$/.test(body) && /\d/.test(body);
  if (name !== 'color-mix') return false;
  const [space, ...colors] = split(body, ',') ?? [];
  if (!space || !/^in (?:srgb|oklab|oklch|hsl)$/.test(space) || colors.length !== 2) return false;
  return colors.every((entry) => {
    const [color, percent, ...rest] = split(entry, ' ') ?? [];
    return rest.length === 0 && color !== undefined && isColor(color) && (percent === undefined || /^\d{1,3}(?:\.\d+)?%$/.test(percent));
  });
}

/** A number with or without unit, a variable, or `calc`, `clamp`, `min`, `max` of them. */
function isMeasure(value: string): boolean {
  if (NUMBER.test(value) || LENGTH.test(value) || VARIABLE.test(value)) return true;
  const call = FUNCTION.exec(value);
  if (!call) return false;
  const [, name, body] = call as unknown as [string, string, string];
  if (!/^(?:calc|clamp|min|max)$/.test(name)) return false;
  return all(split(body, ','), (part) => all(split(part, ' '), (term) => /^[-+*/]$/.test(term) || isMeasure(term)));
}

const isLength = (value: string): boolean => value === '0' || (!NUMBER.test(value) && isMeasure(value));

function isShadow(value: string): boolean {
  if (value === 'none' || VARIABLE.test(value)) return true;
  return all(split(value, ','), (layer) => {
    const parts = split(layer, ' ') ?? [];
    if (parts[0] === 'inset') parts.shift();
    if (parts.length > 2 && isColor(parts.at(-1)!)) parts.pop();
    return parts.length >= 2 && parts.length <= 4 && parts.every(isLength);
  });
}

const GRAMMAR: Record<TokenKind, (value: string) => boolean> = {
  color: isColor,
  typography: (value) => isMeasure(value) || all(split(value, ','), (family) => FAMILY.test(family)),
  spacing: (value) => all(split(value, ' '), isLength),
  radius: (value) => all(split(value, ' '), isLength),
  shadow: isShadow,
};

export function isTokenValue(kind: TokenKind, value: string): boolean {
  // Printable ASCII, and nothing that could end a declaration, a rule or the style element, or start an escape or a comment.
  if (value.length === 0 || value.length > 200 || value !== value.trim()) return false;
  if (!/^[ -~]+$/.test(value) || /[{};<>\\@!`]|\/\*|\*\//.test(value)) return false;
  return GRAMMAR[kind](value);
}

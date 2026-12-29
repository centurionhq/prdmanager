/**
 * What the inspector reads of a design's own values (WO-953): its length tokens, which token a value is, and
 * what a person may type into a field. The server checks every value again when it is saved.
 */
import { isDesignStyleValue } from '@prdm/contracts';
import type { ColorToken } from './element-source.js';

export interface LengthToken {
  readonly name: string;
  readonly px: number;
}

export function lengthTokens(sheets: readonly string[]): LengthToken[] {
  const found = new Map<string, number>();
  for (const sheet of sheets) {
    for (const [, name, amount, unit] of sheet.matchAll(/(?<![\w-])(--[\w-]+)\s*:\s*(\d{1,5}(?:\.\d{1,4})?)(px|rem)\s*(?=[;}<]|$)/g)) {
      if (!found.has(name!)) found.set(name!, Number(amount) * (unit === 'rem' ? 16 : 1));
    }
  }
  return [...found].slice(0, 60).map(([name, px]) => ({ name, px }));
}

export type Measure = 'size' | 'radius' | 'space' | 'width';
const NAMES: Readonly<Record<Measure, RegExp>> = { size: /text|font|size|fs/i, radius: /radius|round/i, space: /space|spacing|gap|pad/i, width: /width/i };

export const tokensFor = (tokens: readonly LengthToken[], measure: Measure): LengthToken[] => tokens.filter((token) => NAMES[measure].test(token.name));

/** A value that is none of the design's measures is said so; a design that declares none has nothing to leave. */
export function offToken(value: string, tokens: readonly LengthToken[], measure: Measure): boolean {
  const known = measure === 'width' ? tokens : tokensFor(tokens, measure);
  const amounts = value.match(/-?\d+(\.\d+)?px/g);
  return known.length > 0 && amounts !== null && amounts.some((amount) => Number.parseFloat(amount) !== 0 && !known.some((token) => Math.abs(token.px - Number.parseFloat(amount)) < 0.5));
}

/** «16px 24px» as it is read in a field. */
export const shown = (value: string): string => value.replace(/(\d)px/g, '$1 px');

const LENGTH = /^(-?\d+(\.\d+)?(px|rem|em|%|vw|vh)?|auto|var\(--[\w-]+\))$/;

/** What was typed, as CSS: a bare number is pixels. `null` when it is not one to four lengths. */
export function typedLength(text: string): string | null {
  const parts = text.trim().replace(/(\d)\s+(px|rem|em|%|vw|vh)(?![\w-])/g, '$1$2').split(/\s+/);
  if (parts.length > 4 || !parts.every((part) => part === '' || LENGTH.test(part))) return null;
  const value = parts.map((part) => (/^-?\d+(\.\d+)?$/.test(part) ? `${part}px` : part)).join(' ');
  return isDesignStyleValue(value) ? value : null;
}

/** `#1f4fa0` and `rgb(31, 79, 160)` are the same color; anything else is compared as written. */
export function sameColor(a: string, b: string): boolean {
  return canonical(a) === canonical(b);
}

function canonical(color: string): string {
  const value = color.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,8})$/.exec(value)?.[1];
  if (!hex) return value.replace(/\s+/g, '').replace(/^rgba\((\d+,\d+,\d+),1\)$/, 'rgb($1)');
  const full = hex.length < 6 ? [...hex].map((digit) => digit + digit).join('') : hex;
  const [red, green, blue, alpha] = [0, 2, 4, 6].map((at) => (at < full.length ? Number.parseInt(full.slice(at, at + 2), 16) : null));
  return alpha === null || alpha === 255 ? `rgb(${red},${green},${blue})` : `rgba(${red},${green},${blue},${Math.round((alpha! / 255) * 100) / 100})`;
}

export const tokenOfColor = (value: string | undefined, tokens: readonly ColorToken[]): ColorToken | null => (value ? (tokens.find((token) => sameColor(token.value, value)) ?? null) : null);

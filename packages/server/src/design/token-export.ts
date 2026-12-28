/**
 * A design system's tokens for use elsewhere (PRD-046 R10, SDD-153, WO-1010). Pure: the CSS is
 * {@link tokensToCss}; JSON round-trips; the Tailwind configuration only holds quoted strings.
 */
import { designTokensSchema, type DesignTokens } from '@prdm/contracts';
import { z } from 'zod';

export { tokensToCss } from './system-tokens.js';

const FORMAT = 'centurion.design-tokens';
const fileSchema = z.strictObject({ format: z.literal(FORMAT), version: z.literal(1), tokens: designTokensSchema });

export const tokensToJson = (tokens: DesignTokens): string => `${JSON.stringify({ format: FORMAT, version: 1, tokens: designTokensSchema.parse(tokens) }, null, 2)}\n`;

export const tokensFromJson = (text: string): DesignTokens => fileSchema.parse(JSON.parse(text)).tokens;

/** Which theme key a token goes under, by the prefix of its name. */
const KEYS: readonly (readonly [prefix: string, key: string])[] = [
  ['font', 'fontFamily'],
  ['text', 'fontSize'],
  ['leading', 'lineHeight'],
  ['tracking', 'letterSpacing'],
  ['weight', 'fontWeight'],
  ['space', 'spacing'],
  ['radius', 'borderRadius'],
  ['elev', 'boxShadow'],
  ['shadow', 'boxShadow'],
];

export function tokensToTailwind(tokens: DesignTokens): string {
  const { color, typography, spacing, radius, shadow } = designTokensSchema.parse(tokens);
  const extend: Record<string, Record<string, string>> = {};
  const add = (key: string, name: string, value: string) => {
    extend[key] = { ...extend[key], [name]: value };
  };
  for (const [name, value] of Object.entries(color.light)) add('colors', name.slice(2), value);
  const groups = [
    [typography, 'fontSize'],
    [spacing, 'spacing'],
    [radius, 'borderRadius'],
    [shadow, 'boxShadow'],
  ] as const;
  for (const [group, fallback] of groups) {
    for (const [name, value] of Object.entries(group)) {
      const bare = name.slice(2);
      const [prefix, key] = KEYS.find(([p]) => bare === p || bare.startsWith(`${p}-`)) ?? ['', fallback];
      add(key, bare === prefix ? 'DEFAULT' : bare.slice(prefix ? prefix.length + 1 : 0), value);
    }
  }
  return `export default ${JSON.stringify({ theme: { extend } }, null, 2)};\n`;
}

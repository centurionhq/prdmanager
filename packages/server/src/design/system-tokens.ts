/** A design system's tokens as CSS custom properties (WO-1002). Only what the grammar accepts is written. */
import { designTokensSchema, type DesignTokens } from '@prdm/contracts';

const block = (selector: string, group: Record<string, string>): string[] =>
  Object.keys(group).length === 0 ? [] : [`${selector} {`, ...Object.entries(group).map(([name, value]) => `  ${name}: ${value};`), '}'];

export function tokensToCss(tokens: DesignTokens): string {
  const { color, typography, spacing, radius, shadow } = designTokensSchema.parse(tokens);
  const dark = block(':root:not([data-theme="light"])', color.dark);
  return [
    ...block(':root', { ...color.light, ...typography, ...spacing, ...radius, ...shadow }),
    ...(dark.length > 0 ? ['@media (prefers-color-scheme: dark) {', ...dark, '}'] : []),
    ...block(':root[data-theme="dark"]', color.dark),
    '',
  ].join('\n');
}

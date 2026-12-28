/** WO-1010: a design system's tokens as JSON, CSS and a Tailwind configuration. */
import { describe, expect, test } from 'vitest';
import type { DesignTokens } from '@prdm/contracts';
import { tokensFromJson, tokensToJson, tokensToTailwind } from '../../src/design/token-export.js';

const tokens: DesignTokens = {
  color: { light: { '--bg': '#ffffff', '--accent-hover': 'color-mix(in oklab, var(--bg), black 8%)' }, dark: { '--bg': '#111111' } },
  typography: { '--font-body': '"SF Mono", sans-serif', '--text-sm': '14px', '--leading-body': '1.5', '--tracking-display': '-0.02em', '--weight-bold': '700' },
  spacing: { '--space-2': '8px' },
  radius: { '--radius-sm': '6px', '--radius': 'var(--radius-sm)' },
  shadow: { '--elev-raised': '0 2px 8px #000' },
};

describe('token export', () => {
  test('JSON goes and comes back without loss', () => {
    expect(tokensFromJson(tokensToJson(tokens))).toEqual(tokens);
  });

  test('JSON refuses another format and values the grammar refuses', () => {
    expect(() => tokensFromJson('nope')).toThrow();
    expect(() => tokensFromJson(JSON.stringify({ tokens }))).toThrow();
    expect(() => tokensFromJson(tokensToJson(tokens).replace('#ffffff', 'url(x)'))).toThrow();
  });

  test('Tailwind gets each token under its own key, every value as a quoted string', () => {
    const output = tokensToTailwind(tokens);
    expect(output.startsWith('export default ')).toBe(true);
    const config = JSON.parse(output.slice('export default '.length).replace(/;\n$/, ''));
    expect(config.theme.extend).toEqual({
      colors: { bg: '#ffffff', 'accent-hover': 'color-mix(in oklab, var(--bg), black 8%)' },
      fontFamily: { body: '"SF Mono", sans-serif' },
      fontSize: { sm: '14px' },
      lineHeight: { body: '1.5' },
      letterSpacing: { display: '-0.02em' },
      fontWeight: { bold: '700' },
      spacing: { '2': '8px' },
      borderRadius: { sm: '6px', DEFAULT: 'var(--radius-sm)' },
      boxShadow: { raised: '0 2px 8px #000' },
    });
  });
});

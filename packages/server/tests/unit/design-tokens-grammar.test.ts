/** WO-1002: a closed grammar per kind of token; what it accepts ends up inside the preview's CSS. */
import { describe, expect, test } from 'vitest';
import { designSystemDocumentSchema, isTokenValue, type TokenKind } from '@prdm/contracts';
import { tokensToCss } from '../../src/design/system-tokens.js';

const tokens = {
  color: { light: { '--bg': '#ffffff', '--accent': '#2563eb' }, dark: { '--bg': '#111111' } },
  typography: { '--font-body': '"SF Mono", Inter, sans-serif' },
  spacing: { '--space-2': '8px' },
  radius: { '--radius-sm': '6px' },
  shadow: { '--elev': '0 2px 8px rgba(0, 0, 0, 0.1)' },
};

const ACCEPTED: [TokenKind, string][] = [
  ['color', '#fff'], ['color', '#ffffffcc'], ['color', 'transparent'], ['color', 'rgb(1, 2, 3)'], ['color', 'rgba(16, 24, 40, 0.11)'],
  ['color', 'oklch(62% 0.2 250 / 50%)'], ['color', 'var(--accent)'], ['color', 'color-mix(in oklab, var(--accent), black 8%)'],
  ['typography', '"Inter", -apple-system, system-ui, sans-serif'], ['typography', '16px'], ['typography', '1.52'], ['typography', '-0.025em'],
  ['typography', 'clamp(1rem, 2vw, 2rem)'], ['typography', '600'],
  ['spacing', '0'], ['spacing', '4px'], ['spacing', '1rem 2rem'], ['radius', '9999px'], ['radius', 'var(--radius-sm)'],
  ['shadow', 'none'], ['shadow', '0 0 0 1px var(--border)'], ['shadow', 'inset 0 1px 2px #000, 0 20px 52px rgba(16, 24, 40, 0.11)'],
];

const HOSTILE = [
  'url(x)', 'URL(https://evil/a.png)', '@import "x"', 'red}', 'red; color: blue', 'a{', 'red /* x */', '*/', '\\75rl(x)', 'red\\', '</style>',
  'expression(alert(1))', 'red !important', 'var(--a, url(x))', 'var(a)', 'image-set("x")', 'a\nb', '"unterminated', '"a}b"', 'attr(x)', 'env(x)',
  `calc(${'('.repeat(50)}1px${')'.repeat(50)})`, '',
];

describe('token grammar', () => {
  test.each(ACCEPTED)('%s accepts %s', (kind, value) => expect(isTokenValue(kind, value)).toBe(true));

  test.each(['color', 'typography', 'spacing', 'radius', 'shadow'] as const)('%s refuses every hostile value', (kind) => {
    expect(HOSTILE.filter((value) => isTokenValue(kind, value))).toEqual([]);
  });

  test('each kind has its own grammar', () => {
    expect(isTokenValue('color', '8px')).toBe(false);
    expect(isTokenValue('spacing', '#fff')).toBe(false);
    expect(isTokenValue('radius', 'Inter, serif')).toBe(false);
    expect(isTokenValue('shadow', '1px')).toBe(false);
  });

  test('the document schema applies it', () => {
    const document = { name: 'A', category: '', rules: '', voice: '', imageRules: '', components: [], tokens };
    expect(designSystemDocumentSchema.safeParse(document).success).toBe(true);
    expect(designSystemDocumentSchema.safeParse({ ...document, tokens: { ...tokens, spacing: { '--s': 'url(x)' } } }).success).toBe(false);
  });

  test('serializes to custom properties, with dark under both ways of asking for it', () => {
    const css = tokensToCss(tokens);
    expect(css).toContain(':root {\n  --bg: #ffffff;\n  --accent: #2563eb;');
    expect(css).toContain('  --font-body: "SF Mono", Inter, sans-serif;');
    expect(css).toContain('@media (prefers-color-scheme: dark) {\n:root:not([data-theme="light"]) {\n  --bg: #111111;');
    expect(css).toContain(':root[data-theme="dark"] {\n  --bg: #111111;');
  });

  test('refuses to serialize what the grammar would not accept', () => {
    expect(() => tokensToCss({ ...tokens, radius: { '--r': '1px} body{display:none' } })).toThrow();
    expect(() => tokensToCss({ ...tokens, radius: { '--r}': '1px' } })).toThrow();
  });
});

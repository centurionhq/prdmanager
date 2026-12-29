import { describe, expect, test } from 'vitest';
import { backgroundOf, judgeColor } from '../../src/components/ColorTokens/contrast-report';

// A dark theme only says what changes: the background and the text it does not repeat are the light ones.
const colors = { light: { '--bg': '#FFFFFF', '--fg': '#111111', '--accent': '#1F4FA0' }, dark: { '--accent': '#EEEEEE' } };

describe('contrast of an inherited color in a dark theme', () => {
  test('the background the dark theme does not repeat is the light one, not black', () => {
    expect(backgroundOf(colors, 'dark')).toBe('#FFFFFF');
    expect(judgeColor(colors, 'dark', '--accent')).toMatchObject({ kind: 'ratio', ok: false });
  });

  test('a color the dark theme does not repeat is judged with its inherited value', () => {
    expect(judgeColor(colors, 'dark', '--fg')).toMatchObject({ kind: 'ratio', ok: true });
  });
});

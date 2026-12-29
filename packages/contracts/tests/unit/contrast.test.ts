/** WCAG contrast shared by the server's critique and the app's color editor (WO-1003, SDD-153). */
import { describe, expect, it } from 'vitest';
import { contrastOfColors, contrastRatio, parseCssColor, readableColor } from '../../src/contrast.js';

const ratio = (fg: string, bg: string): number => {
  const found = contrastOfColors(fg, bg);
  if (found.kind !== 'ratio') throw new Error('expected a ratio');
  return found.ratio;
};

describe('contrast', () => {
  it('matches the known WCAG pairs', () => {
    expect(contrastRatio([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 1);
    expect(ratio('#000', '#fff')).toBeCloseTo(21, 1);
    expect(ratio('#777777', '#FFFFFF')).toBeCloseTo(4.48, 2);
    expect(ratio('white', 'white')).toBe(1);
  });

  it('reads every solid notation', () => {
    expect(parseCssColor('#0f08')).toEqual([0, 255, 0, 0x88 / 255]);
    expect(parseCssColor('rgb(1 2 3)')).toEqual([1, 2, 3, 1]);
    expect(parseCssColor('rgba(1, 2, 3, 0.5)')).toEqual([1, 2, 3, 0.5]);
    expect(parseCssColor('rgb(0 0 0 / 40%)')).toEqual([0, 0, 0, 0.4]);
    expect(parseCssColor('Transparent')).toEqual([0, 0, 0, 0]);
  });

  it('paints a see-through color over what is behind it', () => {
    expect(ratio('rgba(0, 0, 0, 0.5)', '#FFFFFF')).toBeCloseTo(ratio('rgb(128, 128, 128)', '#FFFFFF'), 1);
    expect(ratio('transparent', '#123456')).toBe(1);
    expect(ratio('#000000', 'rgba(0, 0, 0, 0)')).toBeCloseTo(21, 1);
  });

  it('reports what it cannot read instead of judging it', () => {
    expect(contrastOfColors('oklch(50% 0.1 200)', 'var(--x)')).toEqual({ kind: 'unreadable', values: ['oklch(50% 0.1 200)', 'var(--x)'] });
    expect(contrastOfColors('#000', 'color-mix(in srgb, red, blue)')).toEqual({ kind: 'unreadable', values: ['color-mix(in srgb, red, blue)'] });
    expect(parseCssColor('rgb(999, 0, 0)')).toBeNull();
    expect(parseCssColor('constructor')).toBeNull();
  });

  it('offers the closest shade of a color that can be read on the background', () => {
    const darker = readableColor('#F5C400', '#FFFFFF')!;
    expect(darker).toMatch(/^#[0-9A-F]{6}$/);
    expect(ratio(darker, '#FFFFFF')).toBeGreaterThanOrEqual(4.5);
    expect(ratio(darker, '#FFFFFF')).toBeLessThan(5.2);
    const lighter = readableColor('#173C7A', '#17191C')!;
    expect(ratio(lighter, '#17191C')).toBeGreaterThanOrEqual(4.5);
    expect(readableColor('var(--x)', '#FFFFFF')).toBeNull();
  });
});

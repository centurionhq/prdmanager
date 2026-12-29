/** WO-953: the design's own measures and colors, and what may be typed into a field of the inspector. */
import { describe, expect, it } from 'vitest';
import { lengthTokens, offToken, sameColor, typedLength } from '../../src/routes/construir/element/design-values.js';

const TOKENS = lengthTokens([':root{--space-2: 8px; --space-4:1rem; --radius: 2px; --color: #fff}']);

describe('the values of a design', () => {
  it('reads its lengths in pixels', () => {
    expect(TOKENS).toEqual([{ name: '--space-2', px: 8 }, { name: '--space-4', px: 16 }, { name: '--radius', px: 2 }]);
  });

  it('says a value is off token only where the design declares that measure', () => {
    expect(offToken('216px', TOKENS, 'width')).toBe(true);
    expect(offToken('16px 8px', TOKENS, 'space')).toBe(false);
    expect(offToken('22px', TOKENS, 'space')).toBe(true);
    expect(offToken('14px', TOKENS, 'size')).toBe(false);
    expect(offToken('216px', [], 'width')).toBe(false);
  });

  it('takes a bare number as pixels and refuses what is not a length', () => {
    expect(typedLength('14')).toBe('14px');
    expect(typedLength('16 px 8')).toBe('16px 8px');
    expect(typedLength('var(--space-2)')).toBe('var(--space-2)');
    for (const bad of ['grande', '1px;color:red', 'url(x)', '1 2 3 4 5']) expect(typedLength(bad)).toBeNull();
  });

  it('compares a color however it is written', () => {
    expect(sameColor('#1f4fa0', 'rgb(31, 79, 160)')).toBe(true);
    expect(sameColor('#fff', 'rgb(255,255,255)')).toBe(true);
    expect(sameColor('#1f4fa0', 'rgb(31, 79, 161)')).toBe(false);
  });
});

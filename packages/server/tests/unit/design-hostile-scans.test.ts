/** The screen's source is untrusted and up to 1 MB, on the server's only thread: no scan of it may be quadratic. */
import { describe, expect, test } from 'vitest';
import { cssReaching } from '../../src/design/element-css.js';
import { lintDesign } from '../../src/design/lint.js';
import { applySourcePatch } from '../../src/design/source-patches.js';

const SIZE = 200_000;
const page = (body: string) => `<!doctype html>\n<html><head><title>t</title></head><body>${body}</body></html>\n`;
const subjects = { tags: new Set(['a']), classes: new Set<string>(), ids: new Set<string>() };

function quick(work: () => unknown): void {
  const started = performance.now();
  try {
    work();
  } catch {
    // A refusal is fine; taking long to reach it is not.
  }
  expect(performance.now() - started).toBeLessThan(1_500);
}

describe('hostile screens (SDD-161)', () => {
  test.each([
    ['open brackets in a selector', `${'['.repeat(SIZE)}{}`],
    ['open functions in a selector', `${':a('.repeat(SIZE / 3)}{}`],
  ])('the CSS that reaches an element, over %s', (_name, css) => {
    quick(() => cssReaching([css], subjects));
  });

  test('the lint of a tag that never ends', () => {
    quick(() => lintDesign([{ path: 'index.html', content: page(`<${'a-'.repeat(SIZE / 2)}`) }]));
  });

  test.each([
    ['a color style full of space', { kind: 'set-rich-text' as const, id: 'p', runs: [{ text: 'x' }] }, `<p data-cn-id="p"><span style="color:${' '.repeat(SIZE)};x">a</span></p>`],
    ['a text with a long gap', { kind: 'set-text' as const, id: 'p', value: 'x' }, `<p data-cn-id="p">a${' '.repeat(SIZE)}b</p>`],
    ['a style full of comment openings', { kind: 'set-style' as const, id: 'p', styles: { color: 'red' } }, `<p data-cn-id="p" style="*/${'/*'.repeat(SIZE / 2)}">a</p>`],
  ])('an operation over %s', (_name, patch, body) => {
    quick(() => applySourcePatch(page(body), patch));
  });
});

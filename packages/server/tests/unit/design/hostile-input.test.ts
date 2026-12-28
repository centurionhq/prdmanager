/** Hostile sources cannot hold the server's one thread (SDD-142). */
import { describe, expect, test } from 'vitest';
import { checkContrast } from '../../../src/design/contrast.js';
import { validateDesign } from '../../../src/design/validate.js';

const screen = (head: string, body = '<p>x</p>') => `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;

function within(ms: number, work: () => unknown): void {
  const started = performance.now();
  work();
  expect(performance.now() - started).toBeLessThan(ms);
}

describe('hostile input', () => {
  test('comments around a screen are read in linear time', () => {
    for (const content of [`${'<!---->'.repeat(5_000)}x`, `${screen('')}${'<!---->'.repeat(5_000)}x`]) {
      within(1_000, () => expect(validateDesign([{ path: 'index.html', content }]).map((i) => i.code)).toContain('incomplete_document'));
    }
    expect(validateDesign([{ path: 'index.html', content: ` <!-- a --> ${screen('')} <!-- b -->\n` }])).toEqual([]);
  });

  test('contrast is bounded whatever the stylesheet', () => {
    const chain = Array.from({ length: 9 }, (_, i) => `--v${i}:${`var(--v${i + 1}) `.repeat(1_000)}`).join(';');
    const variables = Array.from({ length: 20_000 }, (_, i) => `--a${i}:1`).join(';');
    for (const [css, body] of [
      [`${'a'.repeat(20_000)} >{color:red}`, '<p>x</p>'],
      [`${'a,'.repeat(100_000)}a{${'x:1;'.repeat(50_000)}}`, '<p>x</p>'],
      [`${'.a{color:red}'.repeat(20_000)}`, '<p class="b">x</p>'.repeat(10_000)],
      [`:root{${chain};--v9:x}p{color:var(--v0)}`, '<p>x</p>'],
      [`:root{${variables}}`, '<p style="--z:1">x</p>'.repeat(5_000)],
    ] as const) {
      within(3_000, () => checkContrast([{ path: 'index.html', content: screen(`<style>${css}</style>`, body) }]));
    }
    const links = '<link rel="stylesheet" href="a.css">'.repeat(5_000);
    within(3_000, () => checkContrast([{ path: 'index.html', content: screen(links) }, { path: 'a.css', content: 'p{color:red}'.repeat(50_000) }]));
  }, 30_000);

  test('a stylesheet too large to follow leaves its text unresolved, not clean', () => {
    expect(checkContrast([{ path: 'index.html', content: screen(`<style>${' '.repeat(300_000)}p{color:#eee}</style>`) }])).toEqual({ issues: [], unresolved: 1 });
  });
});

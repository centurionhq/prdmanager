/** Contrast computed from the source, for the critique (SDD-142, WO-965). */
import { describe, expect, test } from 'vitest';
import { checkContrast, contrastRatio } from '../../../src/design/contrast.js';

const screen = (body: string, css = '') => [{ path: 'index.html', content: `<!doctype html><html><head><style>${css}</style></head><body>${body}</body></html>` }];

describe('contrast', () => {
  test('is the WCAG ratio', () => {
    expect(contrastRatio([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 1);
  });

  test('reports text that does not reach it, from inline styles, simple rules and variables, inherited', () => {
    const report = checkContrast(screen('<div class="card"><p data-cn-id="a">gris</p></div><p data-cn-id="b" style="color:#000">negro</p>', ':root{--ink:#aaa}.card{color:var(--ink);background:#fff}'));

    expect(report.issues).toEqual([{ path: 'index.html', elementId: 'a', ratio: 2.32, required: 4.5 }]);
    expect(report.unresolved).toBe(0);
  });

  test('asks less of large text', () => {
    expect(checkContrast(screen('<h1 style="color:#888;font-size:32px">grande</h1>')).issues).toEqual([]);
    expect(checkContrast(screen('<p style="color:#888">chico</p>')).issues).toHaveLength(1);
  });

  test('follows a linked stylesheet of the design', () => {
    const files = [
      { path: 'index.html', content: '<!doctype html><html><head><link rel="stylesheet" href="a.css"></head><body><p>x</p></body></html>' },
      { path: 'a.css', content: 'body{background:#000}' },
    ];

    expect(checkContrast(files).issues).toHaveLength(1);
  });

  test('counts, and does not judge, what it cannot work out', () => {
    for (const [body, css] of [
      ['<p style="color:oklch(0.5 0 0)">x</p>', ''],
      ['<p style="background:linear-gradient(red, blue)">x</p>', ''],
      ['<div class="a"><p>x</p></div>', '.a > p{color:#eee}'],
    ] as const) {
      expect(checkContrast(screen(body, css)), body).toEqual({ issues: [], unresolved: 1 });
    }
  });
});

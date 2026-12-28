/**
 * WO-921: parse5 does quadratic work on some inputs, and it runs on the server's only thread. A screen that
 * would hang it is refused instead.
 */
import { describe, expect, test } from 'vitest';
import { DESIGN_MARKUP_LIMITS, DesignTooComplexError, parseDesignHtml } from '../../src/design/parse.js';
import { sanitizeDesignHtml } from '../../src/design/sanitize.js';
import { validateDesign } from '../../src/design/validate.js';

const MB = 1024 * 1024;
const fill = (unit: string) => unit.repeat(Math.ceil(MB / unit.length)).slice(0, MB);
const numbered = (make: (i: number) => string) => Array.from({ length: 90_000 }, (_, i) => make(i)).join('').slice(0, MB);

describe('parseDesignHtml', () => {
  test.each([
    ['nests too deep', () => fill('<div>')],
    ['has too many elements', () => fill('<br>')],
    ['fosters text out of a table without end', () => `<table>${fill('a<br>')}`],
    ['puts thousands of attributes on one tag', () => `<div ${numbered((i) => `a${i} `)}>`],
    ['piles attributes onto body', () => numbered((i) => `<body a${i}>`)],
    ['grows a list of open formatting', () => numbered((i) => `<p><b x=${i}></p>`)],
  ])('refuses at once a screen that %s', (_name, source) => {
    const html = source();
    const started = Date.now();

    expect(() => parseDesignHtml(html)).toThrow(DesignTooComplexError);
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  test('takes a large ordinary screen', () => {
    const body = '<section class="card"><h2 id="t">Título</h2><p>Un párrafo <a href="#t">con enlace</a>.</p></section>'.repeat(2_000);
    expect(() => parseDesignHtml(`<!doctype html><html><head></head><body>${body}</body></html>`)).not.toThrow();
    expect(DESIGN_MARKUP_LIMITS.maxElements).toBeGreaterThanOrEqual(20_000);
  });

  test('a refused screen is served as a notice and reported by validation', () => {
    const html = fill('<div>');

    expect(sanitizeDesignHtml(html, 'index.html')).toMatch(/demasiado complejo/);
    expect(validateDesign([{ path: 'index.html', content: html }])).toContainEqual(expect.objectContaining({ code: 'too_complex' }));
  });
});

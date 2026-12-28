/** Stylesheets that fetch without writing `url(` as such: found by the browser gate (WO-927). */
import { describe, expect, test } from 'vitest';
import { sanitizeCss } from '../../src/design/sanitize.js';

describe('sanitizeCss against hidden fetches', () => {
  test.each([
    ["u\\72l('https://fuera.test/a')"],
    ["\\75\\72\\6c ('https://fuera.test/a')"],
    ["\\URL(https://fuera.test/a)"],
    ["@\\69mport 'https://fuera.test/a';"],
    ["image-set('https://fuera.test/a' 1x)"],
    ["-webkit-image-set('https://fuera.test/a' 1x)"],
    ["image\\2d set('https://fuera.test/a' 1x)"],
  ])('leaves nothing to fetch in %s', (css) => {
    const cleaned = sanitizeCss(`.a { background-image: ${css} }`);

    expect(cleaned).not.toMatch(/(?<![a-z-])(url\(\s*['"]?https|image-set\(|@import)/i);
    expect(cleaned).not.toMatch(/\\(75|72|6c|69|2d|U)/i);
  });

  test('keeps the escapes that mean something else', () => {
    const css = '.a::before { content: "\\201C \\\\72"; } .\\31 0 { color: red }';

    expect(sanitizeCss(css)).toBe(css);
  });
});

describe('sanitizeCss against malformed and nested forms', () => {
  test.each([
    ['url("https://fuera.test/a\\"b")'],
    ["url(https://fuera.test/a\\'b)"],
    ['url(https://fuera.test/a'],
    ['url("https://fuera.test/a'],
    ["@im@import x;port 'https://fuera.test/a';"],
    ["image-se@import;t('https://fuera.test/a' 1x)"],
    ['url(/**/"https://fuera.test/a")'],
  ])('leaves nothing to fetch in %s', (css) => {
    const cleaned = sanitizeCss(`.a { background: ${css}`);

    expect(cleaned).not.toMatch(/url\((?!""\))|image-set\(|@import/i);
  });

  test('keeps data images and fragments, quoted or not', () => {
    const css = `a{b:url(data:image/png;base64,AAAA);c:url( "#grad" );d:url('data:image/svg+xml,<svg xmlns="x"/>')}`;

    expect(sanitizeCss(css)).toBe(css.replace('<svg xmlns="x"/>', '<svg xmlns="x"/>'));
  });

  test.each([
    ['many unfinished url(', 'url('.repeat(200_000)],
    ['a url( followed by spaces', `url(${' '.repeat(1_000_000)}"`],
    ['many unfinished quoted url(', 'url("'.repeat(200_000)],
  ])('takes linear time on %s', (_name, css) => {
    const started = performance.now();

    sanitizeCss(css);

    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

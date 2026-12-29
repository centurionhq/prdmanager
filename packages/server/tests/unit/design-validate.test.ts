/** WO-921 (PRD-046 R4.6): what a design must satisfy before it is delivered. */
import { describe, expect, test } from 'vitest';
import { validateDesign } from '../../src/design/validate.js';

const page = (body: string, head = '') => `<!doctype html><html lang="es"><head><meta charset="utf-8">${head}</head><body>${body}</body></html>\n`;
const codes = (sources: Record<string, string>) => validateDesign(Object.entries(sources).map(([path, content]) => ({ path, content }))).map((issue) => issue.code);

describe('validateDesign (WO-921)', () => {
  test('accepts a whole design whose references are its own', () => {
    expect(
      codes({
        'index.html': page('<a href="screens/two.html">dos</a><a href="#top">top</a><img src="logo.svg" alt="">', '<link rel="stylesheet" href="css/site.css">'),
        'screens/two.html': page('<a href="../index.html">uno</a>'),
        'css/site.css': 'body{background:url(data:image/png;base64,AA==)}',
        'logo.svg': '<svg/>',
      }),
    ).toEqual([]);
  });

  test('a design needs a screen', () => {
    expect(codes({ 'a.css': '' })).toEqual(['no_screen']);
  });

  test.each([
    ['cut short', '<!doctype html><html><head></head><body><div>ho'],
    ['without doctype', '<html><head></head><body></body></html>'],
    ['a bare fragment', '<div>x</div>'],
    ['cut inside a style', '<!doctype html><html><head><style>a{}'],
  ])('a screen %s is incomplete', (_name, content) => {
    expect(codes({ 'index.html': content })).toContain('incomplete_document');
  });

  test.each([
    ['<script>1</script>', 'script'],
    ['<div onclick="x()">a</div>', 'script'],
    ['<iframe></iframe>', 'forbidden_element'],
    ['<meta http-equiv="refresh" content="0">', 'forbidden_element'],
    ['<img src="https://example.com/a.png">', 'external_reference'],
    ['<a href="//example.com">x</a>', 'external_reference'],
    ['<a href="javascript:1">x</a>', 'external_reference'],
    ['<style>a{background:url(https://example.com/x)}</style>', 'external_reference'],
    ['<div style="background:url(no.svg)">x</div>', 'broken_reference'],
    ['<a href="no.html">x</a>', 'broken_reference'],
    // Ways of writing an address that the preview removes all the same (WO-955).
    ['<style>a{background:u\\72l(https://example.com/x)}</style>', 'external_reference'],
    ['<div style="background:\\75rl(https://example.com/x)">x</div>', 'external_reference'],
    ['<div style="background:image-set(\'https://example.com/a.png\' 1x)">x</div>', 'external_reference'],
    ['<style>a{background:-webkit-image-set("//example.com/a.png" 1x)}</style>', 'external_reference'],
    ['<svg><rect fill="url(https://example.com/p.svg#a)"></rect></svg>', 'external_reference'],
  ])('%s is reported as %s', (body, code) => {
    expect(codes({ 'index.html': page(body) })).toEqual([code]);
  });

  test('an imported stylesheet that is not there is reported from the css file', () => {
    expect(validateDesign([{ path: 'index.html', content: page('') }, { path: 'a.css', content: '@import "b.css";' }])).toEqual([
      expect.objectContaining({ path: 'a.css', code: 'broken_reference' }),
    ]);
  });

  test('stops listing after 50 issues', () => {
    expect(codes({ 'index.html': page('<script></script>'.repeat(80)) })).toHaveLength(50);
  });
});

describe('validateDesign takes linear time on hostile input (SDD-159 C1)', () => {
  const timed = (content: string) => {
    const started = performance.now();
    const found = codes({ 'index.html': content });
    return { found, elapsed: performance.now() - started };
  };

  test.each([
    ['before a document that never starts', `${'<!-- -->'.repeat(26)}<p>`],
    ['after a document that never ends', `${page('x')}${'<!-- -->'.repeat(26)}<p>`],
  ])('repeated comments %s', (_name, content) => {
    const { found, elapsed } = timed(content);

    expect(found).toContain('incomplete_document');
    expect(elapsed).toBeLessThan(500);
  });

  test('a megabyte of comments around a whole document is still whole', () => {
    const comments = '<!-- -->\n'.repeat(60_000);

    const { found, elapsed } = timed(`${comments}${page('x')}${comments}`);

    expect(found).toEqual([]);
    expect(elapsed).toBeLessThan(1_000);
  });
});

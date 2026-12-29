/**
 * WO-1094 (SDD-156, PRD-046 R18): @keyframes and the SVG animations that only change paint or geometry
 * survive sanitizing; anything that could rewrite a link or a handler is removed, element and all.
 */
import { describe, expect, test } from 'vitest';
import { sanitizeDesignHtml, sanitizeSvg } from '../../src/design/sanitize.js';

const clean = (body: string, head = '') => sanitizeDesignHtml(`<!doctype html><html><head>${head}</head><body>${body}</body></html>`, 'index.html');
const svg = (inner: string) => clean(`<svg viewBox="0 0 10 10"><rect id="r" width="2" height="2">${inner}</rect></svg>`);

describe('sanitizeDesignHtml with animations (WO-1094)', () => {
  test('keeps @keyframes and the animation that uses them', () => {
    const css = '@keyframes entra { from { opacity: 0 } to { opacity: 1 } } h1 { animation: entra 2s both }';

    const served = clean('<h1>Hola</h1>', `<style>${css}</style>`);

    expect(served).toContain(css);
  });

  test.each([
    ['animate', '<animate attributeName="opacity" values="0;1" dur="2s" repeatCount="indefinite" begin="0s" fill="freeze"></animate>'],
    ['set', '<set attributeName="fill" to="#ff0000" begin="1s"></set>'],
    ['animateTransform', '<animateTransform attributeName="transform" type="rotate" from="0" to="360" dur="4s"></animateTransform>'],
    ['animateMotion', '<animateMotion path="M0 0 L5 5" dur="3s" rotate="auto"></animateMotion>'],
  ])('keeps a safe <%s> as written', (_name, element) => {
    expect(svg(element)).toContain(element);
  });

  test.each([
    ['animate href', '<animate attributeName="href" values="javascript:alert(1)"/>'],
    ['set href', '<set attributeName="href" to="#x"/>'],
    ['set xlink:href', '<set attributeName="xlink:href" to="https://evil.test/"/>'],
    ['animate a handler', '<animate attributeName="onclick" to="alert(1)"/>'],
    ['set a handler, odd case', '<set attributeName="OnLoad" to="alert(1)"/>'],
    ['animate style', '<animate attributeName="style" to="background:url(https://evil.test/)"/>'],
    ['animate class', '<animate attributeName="class" to="x"/>'],
    ['no target attribute', '<set to="javascript:alert(1)"/>'],
    ['a javascript: value', '<animate attributeName="fill" values="red;JaVaScRiPt:alert(1)"/>'],
    ['an encoded javascript: value', '<animate attributeName="fill" to="java&#9;script:alert(1)"/>'],
    ['animateTransform of another attribute', '<animateTransform attributeName="href" to="1"/>'],
  ])('removes the whole element: %s', (_name, element) => {
    const served = svg(element);

    expect(served).not.toMatch(/<animate|<set|javascript|evil\.test|alert/i);
    expect(served).toContain('<rect');
  });

  test('takes handlers and remote targets off a kept animation', () => {
    const served = svg('<animate attributeName="opacity" to="1" onbegin="alert(1)" href="https://evil.test/a#b" xlink:href="javascript:alert(1)" dur="1s"/>');

    expect(served).toContain('<animate attributeName="opacity" to="1" dur="1s">');
    expect(served).not.toMatch(/onbegin|evil|javascript/);
  });

  test('a url() in an animated value cannot fetch', () => {
    expect(svg('<animate attributeName="fill" values="url(https://evil.test/a);red" dur="1s"/>')).not.toContain('evil.test');
  });

  test('keeps what the design says for reduced motion', () => {
    const css = '@media (prefers-reduced-motion: reduce) { * { animation: none } }';

    expect(clean('<p>x</p>', `<style>${css}</style>`)).toContain(css);
  });

  test('a design cannot bring the mark that lifts the pause', () => {
    expect(clean('<html data-cn-motion="on"><p>x</p>')).not.toContain('data-cn-motion="');
  });

  test('an uploaded SVG keeps its safe animation and loses the rest', () => {
    const served = sanitizeSvg('<svg><circle r="1"><animate attributeName="r" values="1;2" dur="1s"/><set attributeName="href" to="x"/></circle></svg>')!;

    expect(served).toContain('attributeName="r"');
    expect(served).not.toContain('<set');
  });
});

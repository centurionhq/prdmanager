/**
 * Stable element ids (PRD-046 R9.6, SDD-141, WO-922): every element a person can point at carries a
 * `data-cn-id`, written into the source without reserializing it, and kept when the screen is generated again.
 */
import { describe, expect, test } from 'vitest';
import { assignElementIds, indexElements } from '../../src/design/element-ids.js';
import { sanitizeDesignHtml } from '../../src/design/sanitize.js';

function sequence(): () => string {
  let next = 0;
  return () => `cn-${String((next += 1)).padStart(8, '0')}`;
}

const assign = (source: string, previous?: string, createId = sequence()) => assignElementIds(source, { previous, createId });

const page = (body: string): string => `<!doctype html>\n<html>\n<head>\n  <title>t</title>\n  <style>p{color:red}</style>\n</head>\n<body>\n${body}\n</body>\n</html>\n`;

/** The id of the element whose start tag is followed by `text`. */
function idOf(html: string, text: string): string | undefined {
  return new RegExp(`data-cn-id="([^"]+)"[^>]*>${text}`).exec(html)?.[1];
}

const withoutIds = (html: string): string => html.replace(/ data-cn-id="[^"]*"/g, '');

describe('assignElementIds', () => {
  test('gives an id to the body and to everything in it, and changes nothing else', () => {
    const source = page(`  <H1 CLASS='a'  >Hola</H1>\n  <p>uno<br>dos <img src=logo.svg alt="a > b"/></p>\n  <!-- <p>no</p> -->\n  <ul>\n    <li>x\n    <li>y\n  </ul>`);

    const { html, lost } = assign(source);

    expect(withoutIds(html)).toBe(source);
    expect(html.match(/data-cn-id=/g)).toHaveLength(7);
    expect(html).toContain('<H1 data-cn-id="cn-00000002" CLASS=\'a\'  >');
    expect(html).toContain('<img data-cn-id="cn-00000004" src=logo.svg alt="a > b"/>');
    expect(html).not.toMatch(/<(head|title|style|html|br) data-cn-id/);
    expect(lost).toEqual([]);
  });

  test('only the root of a drawing gets an id', () => {
    const { html } = assign(page('<svg viewBox="0 0 1 1"><g><path d="M0 0"/></g></svg>'));

    expect(html).toContain('<svg data-cn-id="cn-00000002" viewBox');
    expect(html).toContain('<g><path d="M0 0"/></g>');
  });

  test('keeps the ids already there, so a second pass changes nothing', () => {
    const first = assign(page('<main><p>uno</p></main>')).html;

    expect(assignElementIds(first).html).toBe(first);
  });

  test('gives a new id to a repeated or malformed one', () => {
    const { html } = assign(page('<p data-cn-id="igual">uno</p><p data-cn-id="igual">dos</p><p data-cn-id="con espacio">tres</p><p data-cn-id>cuatro</p>'));

    expect(idOf(html, 'uno')).toBe('igual');
    for (const text of ['dos', 'tres', 'cuatro']) expect(idOf(html, text)).toMatch(/^cn-/);
    expect(new Set(indexElements(html).map((element) => element.id)).size).toBe(5);
    expect(html).not.toContain('con espacio');
  });

  test.each([
    ['CRLF lines', page('<div>\r\n<p>uno</p>\r\n</div>').replaceAll('\n', '\r\n')],
    ['characters outside the basic plane', page('<p title="🙂🙂">😀</p><p>después</p>')],
    ['a byte order mark', `\uFEFF${page('<p>uno</p>')}`],
    ['markup the parser has to repair', page('<p><b>uno<p>dos</b></p><table><div>fuera</div><tr><td>celda</td></tr></table><image src="x">')],
    ['an unclosed document', '<!doctype html><body><div><p>uno'],
  ])('does not corrupt a source with %s', (_name, source) => {
    const { html } = assign(source);

    expect(withoutIds(html)).toBe(source);
    const ids = indexElements(html).map((element) => element.id);
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.every((id) => id !== undefined)).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test('the ids survive what is done to serve the screen', () => {
    const { html } = assign(page('<p>uno</p><svg><rect/></svg>'));

    const served = sanitizeDesignHtml(html, 'index.html');

    for (const { id } of indexElements(html)) expect(served).toContain(`data-cn-id="${id}"`);
  });

  test('random ids do not repeat between calls', () => {
    const source = page('<p>uno</p>');

    expect(assignElementIds(source).html).not.toBe(assignElementIds(source).html);
  });
});

describe('assignElementIds after the screen is generated again', () => {
  const before = assign(
    page('<header id="top"><h1>Ventas</h1></header><section class="kpi"><p class="valor">10</p><p class="rotulo">Pedidos</p></section><img src="a.svg" alt="logo"><footer>Pie</footer>'),
  ).html;
  const again = (body: string) => assign(page(body), before, () => 'cn-nuevo' + Math.random().toString(36).slice(2, 8));

  test('an element keeps its id when it moves, changes its text or gains a sibling', () => {
    const { html, lost } = again(
      '<nav>Menú</nav><section class="kpi"><p class="rotulo">Pedidos</p><p class="valor">12</p></section><header id="top" class="nuevo"><h1>Ventas</h1></header><img src="a.svg" alt="logo"><footer>Pie</footer>',
    );

    expect(idOf(html, 'Pedidos')).toBe(idOf(before, 'Pedidos'));
    expect(idOf(html, 'Ventas')).toBe(idOf(before, 'Ventas'));
    expect(idOf(html, '<h1')).toBe(idOf(before, '<h1'));
    expect(idOf(html, 'Pie')).toBe(idOf(before, 'Pie'));
    expect(/<img data-cn-id="([^"]+)"/.exec(html)?.[1]).toBe(/<img data-cn-id="([^"]+)"/.exec(before)?.[1]);
    expect(idOf(html, 'Menú')).toMatch(/^cn-nuevo/);
    expect(lost).toEqual([]);
  });

  test('reports the ids it could not carry over, and never reuses one for something else', () => {
    const { html, lost } = again('<header id="top"><h1>Ventas</h1></header><blockquote>Otra cosa</blockquote>');

    expect(lost).toContain(idOf(before, 'Pedidos'));
    expect(lost).toContain(idOf(before, 'Pie'));
    expect(idOf(html, 'Otra cosa')).toMatch(/^cn-nuevo/);
  });

  test('does not guess between two elements that look the same', () => {
    const twins = assign(page('<p>igual</p><p>igual</p>')).html;

    const { html, lost } = assign(page('<div><p>igual</p></div>'), twins, sequence());

    expect(lost).toHaveLength(2);
    expect(html.match(/data-cn-id=/g)).toHaveLength(3);
    for (const id of lost) expect(html).not.toContain(`data-cn-id="${id}"`);
  });
});

describe('assignElementIds on awkward screens', () => {
  test('a copied id stays with the element that had it, not with the first that repeats it', () => {
    const before = page('<ul data-cn-id="l"><li data-cn-id="a">Uno</li></ul>');

    const { html, lost } = assign(page('<ul data-cn-id="l"><li data-cn-id="a">Nuevo</li><li data-cn-id="a">Uno</li></ul>'), before);

    expect(idOf(html, 'Uno')).toBe('a');
    expect(idOf(html, 'Nuevo')).not.toBe('a');
    expect(lost).toEqual([]);
  });

  test('the same place is not enough to be the same element', () => {
    const before = assign(page('<main><p>Precio: 10</p></main>')).html;

    const { html, lost } = assign(page('<main><p>Política de privacidad</p></main>'), before);

    expect(lost).toContain(idOf(before, 'Precio'));
    expect(idOf(html, 'Política')).not.toBe(idOf(before, 'Precio'));
  });

  test('the same place with part of the same words is', () => {
    const before = assign(page('<h1>Ventas</h1>')).html;

    expect(assign(page('<h1>Ventas netas</h1>'), before).lost).toEqual([]);
  });

  test.each([
    ['a body full of attributes', `<!doctype html><body ${Array.from({ length: 64 }, (_, n) => `data-a${n}`).join(' ')}><p>x</p></body>`],
    ['an element full of attributes', page(`<div ${Array.from({ length: 256 }, (_, n) => `data-a${n}`).join(' ')}>x</div>`)],
  ])('does not push %s over what can be parsed', (_name, source) => {
    const { html } = assign(source);

    expect(() => indexElements(html)).not.toThrow();
  });

  test('takes linear time on a screen of a megabyte', () => {
    const source = page(`<p>${'x'.repeat(40)}</p>`.repeat(19_000));
    const started = performance.now();

    assignElementIds(source);

    expect(performance.now() - started).toBeLessThan(3_000);
  });
});

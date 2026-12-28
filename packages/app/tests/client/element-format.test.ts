/**
 * @vitest-environment jsdom
 *
 * WO-1176 (SDD-163 B-10): what the bar reads of the picked element in the screen's source, and the stretches it
 * sends back when a range or the whole text is formatted.
 */
import { describe, expect, it } from 'vitest';
import { colorTokens, formatRuns, isAll, readElement, relativeTo } from '../../src/routes/construir/element/element-source';

const source = (body: string) => `<!doctype html><html><head><style>:root{--marca:#1f4fa0;--ancho:12px}</style></head><body>${body}</body></html>`;

describe('readElement', () => {
  it('reads the text as stretches, with the spaces counted as the screen counts them', () => {
    const element = readElement(source('<p data-cn-id="p">Uno <b data-cn-id="b">dos</b>   tres\n<br><span data-cn-id="s" style="color: red">cua<i>tro</i></span></p>'), 'p')!;
    expect(element.tag).toBe('p');
    expect(element.kind).toBe('text');
    expect(element.runs).toEqual([{ text: 'Uno ' }, { text: 'dos', bold: true }, { text: ' tres ' }, { text: '\n' }, { text: 'cua', color: 'red' }, { text: 'tro', color: 'red', italic: true }]);
  });

  it('keeps the destination of a link and refuses to rewrite other structure', () => {
    expect(readElement(source('<p data-cn-id="p">ver <a href="b.html"><u>acá</u></a></p>'), 'p')!.runs).toEqual([{ text: 'ver ' }, { text: 'acá', underline: true, href: 'b.html' }]);
    expect(readElement(source('<p data-cn-id="p">con <span class="chip">clase</span></p>'), 'p')!.runs).toBeNull();
    expect(readElement(source('<p data-cn-id="p">fuera <a href="https://x.test">x</a></p>'), 'p')!.runs).toBeNull();
  });

  it.each([
    ['<h2 data-cn-id="x">t</h2>', 'text'],
    ['<ul data-cn-id="x"><li>a</li></ul>', 'text'],
    ['<button data-cn-id="x">ok</button>', 'button'],
    ['<a data-cn-id="x" href="b.html">ir</a>', 'button'],
    ['<img data-cn-id="x" src="a.png" alt="Foto">', 'image'],
    ['<div data-cn-id="x"><p>a</p></div>', 'container'],
    ['<div data-cn-id="x">sólo texto</div>', 'text'],
    ['<input data-cn-id="x">', 'other'],
  ])('tells what kind of element %s is', (body, kind) => {
    expect(readElement(source(body), 'x')!.kind).toBe(kind);
  });

  it('knows the list an item belongs to, the ancestors and nothing about a missing element', () => {
    const item = readElement(source('<div data-cn-id="d"><ul data-cn-id="u"><li data-cn-id="x">a</li></ul></div>'), 'x')!;
    expect(item.listId).toBe('u');
    expect(item.lineage).toEqual(['x', 'u', 'd']);
    expect(readElement(source('<p data-cn-id="p">a</p>'), 'no')).toBeNull();
    expect(readElement(source('<p data-cn-id="p">a</p>'), 'a"] *')).toBeNull();
  });
});

describe('formatRuns', () => {
  const runs = [{ text: 'Uno ' }, { text: 'dos', bold: true }, { text: ' tres' }];

  it('formats only the range, cutting the stretches at its ends and joining equal neighbours', () => {
    expect(formatRuns(runs, { start: 2, end: 6 }, { italic: true })).toEqual([{ text: 'Un' }, { text: 'o ', italic: true }, { text: 'do', bold: true, italic: true }, { text: 's', bold: true }, { text: ' tres' }]);
    expect(formatRuns(runs, { start: 0, end: 12 }, { bold: true })).toEqual([{ text: 'Uno dos tres', bold: true }]);
    expect(formatRuns(runs, { start: 4, end: 7 }, { bold: false })).toEqual([{ text: 'Uno dos tres' }]);
    expect(formatRuns([{ text: 'x', color: 'red', href: 'a.html' }], { start: 0, end: 1 }, { color: null, href: null })).toEqual([{ text: 'x' }]);
  });

  it('says whether a whole range has a mark already', () => {
    expect(isAll(runs, { start: 4, end: 7 }, 'bold')).toBe(true);
    expect(isAll(runs, { start: 3, end: 7 }, 'bold')).toBe(false);
  });
});

it('offers the colors the design declares, and no other variable', () => {
  expect(colorTokens([source(''), ':root { --fondo: rgb(1, 2, 3); --raro: url(x); --marca: #fff }'])).toEqual([
    { name: '--marca', value: '#1f4fa0' },
    { name: '--fondo', value: 'rgb(1, 2, 3)' },
  ]);
});

it('writes a destination relative to the screen it leaves from', () => {
  expect(relativeTo('index.html', 'detalle.html')).toBe('detalle.html');
  expect(relativeTo('a/uno.html', 'dos.html')).toBe('../dos.html');
  expect(relativeTo('a/uno.html', 'a/dos.html')).toBe('dos.html');
});

// The screen is written by a model: what is read of it on every render must not be able to freeze the app.
describe('a hostile screen is read in linear time', () => {
  const LIMIT_MS = 2_000;
  const timed = <T>(work: () => T): { result: T; ms: number } => {
    const from = performance.now();
    const result = work();
    return { result, ms: performance.now() - from };
  };

  it('looks for colors past a very long run of dashes', () => {
    const { result, ms } = timed(() => colorTokens([`/*${'-'.repeat(60_000)}*/ :root{--marca:#fff}`]));
    expect(result).toEqual([{ name: '--marca', value: '#fff' }]);
    expect(ms).toBeLessThan(LIMIT_MS);
  }, 60_000);

  it('reads the color of a stretch whose style is full of spaces', () => {
    const { result, ms } = timed(() => readElement(source(`<p data-cn-id="p"><span style="color: a${' '.repeat(4_000)}b ;">x</span></p>`), 'p')!);
    expect(result.runs).toEqual([{ text: 'x', color: `a${' '.repeat(4_000)}b` }]);
    expect(ms).toBeLessThan(LIMIT_MS);
  }, 60_000);

  it('joins the stretches of a text with very many line breaks', () => {
    const { result, ms } = timed(() => readElement(source(`<p data-cn-id="p">${'<br>'.repeat(40_000)}</p>`), 'p')!);
    expect(result.runs).toHaveLength(40_000);
    expect(ms).toBeLessThan(LIMIT_MS);
  }, 60_000);
});

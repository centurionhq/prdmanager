/** WO-1176 (SDD-163 §Controles por tipo de elemento): each kind of element gets its controls and no other. */
import { describe, expect, it } from 'vitest';
import { readElement } from '../../src/routes/construir/element/element-source';
import { toolbarItems, type ElementActions } from '../../src/routes/construir/element/toolbar-items';

const idsFor = (body: string, compact = false) =>
  toolbarItems({ element: readElement(body, 'x')!, styles: {}, range: null, tokens: [], destinations: [], compact, actions: {} as ElementActions }).map((item) => ({ id: item.id, more: item.more === true, unavailable: item.unavailable !== undefined }));
const ids = (body: string) => idsFor(body).map((item) => item.id);

describe('toolbarItems', () => {
  it.each([
    ['<p data-cn-id="x">t</p>', ['style', 'bold', 'italic', 'underline', 'color', 'list', 'align', 'link', 'lock', 'comment', 'adjust', 'ask']],
    ['<button data-cn-id="x">t</button>', ['style', 'bold', 'background', 'align', 'link', 'lock', 'comment', 'adjust', 'ask']],
    ['<img data-cn-id="x" src="a.png">', ['replace', 'alt', 'fit', 'radius', 'align', 'lock', 'comment', 'adjust', 'ask']],
    ['<div data-cn-id="x"><p>a</p></div>', ['background', 'padding', 'row', 'column', 'gap', 'align', 'lock', 'comment', 'adjust', 'ask']],
    ['<input data-cn-id="x">', ['lock', 'comment', 'adjust', 'ask']],
  ])('%s', (body, expected) => {
    expect(ids(body)).toEqual(expected);
  });

  it('only lets a link lead somewhere', () => {
    expect(idsFor('<button data-cn-id="x">t</button>').find((item) => item.id === 'link')!.unavailable).toBe(true);
    expect(idsFor('<a data-cn-id="x" href="#">t</a>').find((item) => item.id === 'link')!.unavailable).toBe(false);
  });

  it('keeps on a phone the row the artboard draws and puts the rest behind «Más»', () => {
    const row = (body: string) => idsFor(body, true).filter((item) => !item.more).map((item) => item.id);
    expect(row('<h1 data-cn-id="x">t</h1>')).toEqual(['style', 'bold', 'color', 'link', 'lock', 'adjust']);
    expect(row('<button data-cn-id="x">t</button>')).toEqual(['style', 'background', 'link', 'lock', 'adjust', 'ask']);
  });
});

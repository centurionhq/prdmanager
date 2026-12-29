// @vitest-environment jsdom
/**
 * A screen is untrusted: in a browser a named control replaces the property of the same name on its form, and a
 * named image the one on the document. jsdom does not do it, so it is done here to what gets parsed.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { layersOf } from '../../src/routes/construir/element/design-layers.js';

const real = DOMParser.prototype.parseFromString;
afterEach(() => vi.restoreAllMocks());

describe('layers of a screen that names its controls after the DOM', () => {
  it('names them all the same', () => {
    vi.spyOn(DOMParser.prototype, 'parseFromString').mockImplementation(function (this: DOMParser, html, type) {
      const page = real.call(this, html, type);
      const form = page.querySelector('form')!;
      const control = form.firstElementChild;
      const image = page.querySelector('img');
      // Not `localName` nor `parentElement`, which jsdom's own selector engine reads from the outside.
      for (const name of ['querySelector', 'getAttribute', 'tagName', 'textContent', 'matches']) Object.defineProperty(form, name, { value: control });
      Object.defineProperty(page, 'body', { value: image });
      return page;
    });
    const layers = layersOf('<body><form data-cn-id="f"><input name="querySelector"><button data-cn-id="b">Avisar</button></form><img name="body" alt=""></body>');
    expect(layers.map(({ id, depth, name }) => [id, depth, name])).toEqual([
      ['f', 0, 'Formulario'],
      ['b', 1, 'Botón «Avisar»'],
    ]);
  });
});

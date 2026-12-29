// @vitest-environment jsdom
/**
 * A screen is untrusted: in a browser a named control replaces the property of the same name on its form, and a
 * named image the one on the document. jsdom does not do it, so it is done here to what gets parsed.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { changedElements } from '../../src/routes/construir/element/changed-elements.js';
import { anchorsOf, readElement } from '../../src/routes/construir/element/element-source.js';

const real = DOMParser.prototype.parseFromString;
afterEach(() => vi.restoreAllMocks());

// Not `localName`, `nodeType`, `parentElement` nor `parentNode`, which jsdom's own selector engine reads from the outside.
const ON_FORM = ['querySelector', 'querySelectorAll', 'getAttribute', 'getAttributeNames', 'childNodes', 'textContent', 'closest', 'id', 'previousElementSibling', 'nextElementSibling'];
const ON_PAGE = ['querySelector', 'querySelectorAll', 'body'];

function clobber(): void {
  vi.spyOn(DOMParser.prototype, 'parseFromString').mockImplementation(function (this: DOMParser, html, type) {
    const page = real.call(this, html, type);
    const image = page.querySelector('img')!;
    const form = page.querySelector('form')!;
    for (const name of ON_FORM) Object.defineProperty(form, name, { value: image });
    for (const name of ON_PAGE) Object.defineProperty(page, name, { value: image });
    return page;
  });
}

const SCREEN =
  '<style>.a{color:var(--c)}</style><body><p data-cn-id="p">Antes</p><form data-cn-id="f" id="alta" class="a" style="color:var(--c)"><input name="querySelector"><button data-cn-id="b">Avisar</button></form><ul data-cn-id="u"><li data-cn-id="i">Uno</li></ul><img name="body" alt=""></body>';

describe('a screen that names its controls after the DOM', () => {
  it('reads the picked form all the same', () => {
    clobber();
    expect(readElement(SCREEN, 'f')).toMatchObject({ tag: 'form', kind: 'container', lineage: ['f'], runs: null, previousId: 'p', nextId: 'u' });
  });

  it('reads an element inside it, and what holds it', () => {
    clobber();
    expect(readElement(SCREEN, 'b')).toMatchObject({ tag: 'button', kind: 'button', lineage: ['b', 'f'], listId: null });
    expect(readElement(SCREEN, 'i')).toMatchObject({ listId: 'u', runs: [{ text: 'Uno' }] });
  });

  it('says what is inside an element', () => {
    expect(readElement(SCREEN, 'f')?.inside).toEqual(['b']);
  });

  it('finds the anchors', () => {
    clobber();
    expect(anchorsOf(SCREEN)).toEqual(['alta']);
  });

  it('finds the elements a style reaches', () => {
    clobber();
    expect(changedElements(SCREEN, [], ['--c'])).toEqual(['f']);
  });
});

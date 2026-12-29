/** WO-1040 (SDD-154, F5-19): a deck is slides with an id, and speaker notes that live inside their slide. */
import { loadSkillCatalog } from '@prdm/design-content';
import { describe, expect, test } from 'vitest';
import { readDeck } from '../../src/design/deck.js';
import { validateDesign } from '../../src/design/validate.js';

const page = (body: string) => `<!doctype html><html lang="es"><head><meta charset="utf-8"></head><body>${body}</body></html>\n`;
const slide = (id: string, inner = '<h2>Título</h2>') => `<section class="slide" id="${id}">${inner}</section>`;
const codes = (body: string) => validateDesign([{ path: 'index.html', content: page(body) }], { kind: 'deck' }).map((issue) => issue.code);

describe('readDeck (WO-1040)', () => {
  test('reads each slide with its title and its notes, in order', () => {
    const source = page(`${slide('s1', '<h1>Hola <em>equipo</em></h1><aside class="notes">Saludar.</aside>')}\n${slide('s2', '<p>Sin título</p>')}`);
    expect(readDeck(source).map(({ id, title, notes }) => ({ id, title, notes }))).toEqual([
      { id: 's1', title: 'Hola equipo', notes: 'Saludar.' },
      { id: 's2', title: 'Sin título', notes: '' },
    ]);
  });

  // Read once per level, notes nested hundreds deep would hold hundreds of copies of their text.
  test('notes nested in notes are part of them, not notes of their own', () => {
    const source = page(slide('s1', '<aside class="notes">uno <aside class="notes">dos</aside></aside><aside class="notes">tres</aside>'));
    expect(readDeck(source)[0]!.notes).toBe('uno dos\ntres');
  });

  test('each slide says where it is written, so the rest can be left byte for byte', () => {
    const source = page(`${slide('s1')}\n${slide('s2')}`);
    expect(readDeck(source).map(({ start, end }) => source.slice(start, end))).toEqual([slide('s1'), slide('s2')]);
  });
});

describe('validateDesign for a deck (WO-1040)', () => {
  test('accepts slides with their own notes', () => {
    expect(codes(slide('s1', '<h2>A</h2><aside class="notes">n</aside>') + slide('s2'))).toEqual([]);
  });

  test.each([
    ['without slides', '<main><h1>x</h1></main>', 'no_slides'],
    ['with a slide without id', `${slide('s1')}<section class="slide">x</section>`, 'slide_without_id'],
    ['with a repeated id', slide('s1') + slide('s1'), 'duplicate_slide_id'],
    ['with notes outside a slide', `${slide('s1')}<aside class="notes">n</aside>`, 'misplaced_notes'],
    ['with a slide inside another element', `${slide('s1')}<div>${slide('s2')}</div>`, 'misplaced_slide'],
  ])('a deck %s is not delivered', (_name, body, code) => {
    expect(codes(body)).toContain(code);
  });

  test('other kinds of design are not asked for slides', () => {
    expect(validateDesign([{ path: 'index.html', content: page('<h1>x</h1>') }], { kind: 'dashboard' })).toEqual([]);
  });

  test('the deck skill’s seed is a deck, and hides its notes', async () => {
    const seed = (await loadSkillCatalog()).get('deck')!.files.get('seed.html')!;
    expect(validateDesign([{ path: 'index.html', content: seed }], { kind: 'deck' })).toEqual([]);
    expect(readDeck(seed)[0]!.notes).not.toBe('');
    expect(seed).toMatch(/\.notes \{ display: none; \}/);
  });
});

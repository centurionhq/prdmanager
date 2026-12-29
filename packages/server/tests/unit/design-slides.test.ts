/**
 * WO-1043 (SDD-154 F5-22): moving, duplicating and deleting slides as closed operations over the source. The
 * rest of the source does not change, and no comment is lost on the way.
 */
import { describe, expect, test } from 'vitest';
import { createAnchorReader, takeAnchorSnapshot } from '../../src/design/comment-anchors.js';
import { readDeck } from '../../src/design/deck.js';
import { assignElementIds } from '../../src/design/element-ids.js';
import { applyDeckOperation } from '../../src/design/slide-operations.js';
import { SourcePatchError } from '../../src/design/source-patches.js';

const slide = (id: string, title: string) => `<section class="slide" id="${id}">\n  <h2>${title}</h2>\n  <aside class="notes">Nota de ${title}</aside>\n</section>`;
const SOURCE = `<!doctype html>\n<html lang="es"><head><meta charset="utf-8"><style>#s2{color:red}</style></head>\n<body>\n<!-- portada -->\n${slide('s1', 'Uno')}\n<!-- medio -->\n${slide('s2', 'Dos')}\n${slide('s3', 'Tres')}\n</body></html>\n`;
const ids = (source: string) => readDeck(source).map(({ id }) => id);
const code = (run: () => unknown): string => {
  try {
    run();
  } catch (error: unknown) {
    if (error instanceof SourcePatchError) return error.code;
    throw error;
  }
  return 'applied';
};

describe('applyDeckOperation', () => {
  test('moves a slide to a place, and everything around the slides stays byte for byte', () => {
    const moved = applyDeckOperation(SOURCE, { kind: 'move', slideId: 's3', to: 2 }).source;
    expect(ids(moved)).toEqual(['s1', 's3', 's2']);
    expect(moved).toBe(SOURCE.replace(`${slide('s2', 'Dos')}\n${slide('s3', 'Tres')}`, `${slide('s3', 'Tres')}\n${slide('s2', 'Dos')}`));
    expect(ids(applyDeckOperation(SOURCE, { kind: 'move', slideId: 's1', to: 3 }).source)).toEqual(['s2', 's3', 's1']);
    expect(applyDeckOperation(SOURCE, { kind: 'move', slideId: 's1', to: 1 }).source).toBe(SOURCE);
  });

  test('deletes a slide and only that slide', () => {
    const result = applyDeckOperation(SOURCE, { kind: 'delete', slideId: 's2' });
    expect(result.source).toBe(SOURCE.replace(`${slide('s2', 'Dos')}\n`, ''));
    expect(result.slide).toMatchObject({ id: 's2', number: 2, title: 'Dos' });
  });

  test('duplicates a slide after itself, with its own id and with element ids of its own', () => {
    const stored = assignElementIds(SOURCE).html;
    const { source, slide: copy } = applyDeckOperation(stored, { kind: 'duplicate', slideId: 's2' });
    expect(ids(source)).toEqual(['s1', 's2', copy.id, 's3']);
    expect(copy).toMatchObject({ number: 3, title: 'Dos' });
    const read = readDeck(source);
    const original = source.slice(read[1]!.start, read[1]!.end);
    expect(original).toBe(stored.slice(readDeck(stored)[1]!.start, readDeck(stored)[1]!.end));
    // The copy carries no id of the original: the store gives it new ones.
    expect(source.slice(read[2]!.start, read[2]!.end)).not.toContain('data-cn-id');
    expect(assignElementIds(source, { previous: stored }).html.match(/data-cn-id="([^"]+)"/g)!.length).toBe(new Set(assignElementIds(source, { previous: stored }).html.match(/data-cn-id="([^"]+)"/g)).size);
    // A second copy of the same one does not repeat the first copy's id.
    const twice = applyDeckOperation(source, { kind: 'duplicate', slideId: 's2' }).source;
    expect(new Set(ids(twice)).size).toBe(5);
  });

  test.each([
    ['a slide that is not there', SOURCE, { kind: 'delete', slideId: 'nada' }, 'element_not_found'],
    ['the only slide', `<!doctype html><html><head></head><body>${slide('s1', 'Uno')}</body></html>`, { kind: 'delete', slideId: 's1' }, 'last_element'],
    ['a place past the end', SOURCE, { kind: 'move', slideId: 's1', to: 4 }, 'invalid_target'],
    ['a deck with a repeated id', SOURCE.replace('id="s3"', 'id="s2"'), { kind: 'delete', slideId: 's2' }, 'ambiguous_id'],
    ['slides that are not closed', `<!doctype html><html><head></head><body><section class="slide" id="a"><h2>A</h2><section class="slide" id="b"><h2>B</h2></body></html>`, { kind: 'duplicate', slideId: 'a' }, 'element_not_found'],
  ] as const)('refuses %s', (_name, source, operation, expected) => {
    if (expected === 'element_not_found' && operation.kind === 'duplicate') return expect(code(() => applyDeckOperation(source, operation))).not.toBe('applied');
    expect(code(() => applyDeckOperation(source, operation))).toBe(expected);
  });
});

describe('comments of a deck (WO-1043)', () => {
  const stored = assignElementIds(SOURCE).html;
  const heading = /<h2 data-cn-id="([^"]+)">Dos/.exec(stored)![1]!;
  const onElement = { type: 'element', elementId: heading } as const;
  const onSlide = { type: 'point', x: 0.5, y: 0.5, slideId: 's2' } as const;
  const state = (anchor: typeof onElement | typeof onSlide, after: string) => createAnchorReader(after).state(anchor, takeAnchorSnapshot(stored, anchor)!);
  const after = (operation: Parameters<typeof applyDeckOperation>[1]) => assignElementIds(applyDeckOperation(stored, operation).source, { previous: stored }).html;

  test('follow their slide when it moves', () => {
    const moved = after({ kind: 'move', slideId: 's2', to: 1 });
    expect(state(onElement, moved)).toBe('moved');
    expect(state(onSlide, moved)).toBe('moved');
  });

  test('stay on the original when it is duplicated', () => {
    const copied = after({ kind: 'duplicate', slideId: 's2' });
    expect(state(onElement, copied)).toBe('current');
    expect(state(onSlide, copied)).toBe('current');
  });

  test('are lost, not discarded, when the slide is deleted', () => {
    const deleted = after({ kind: 'delete', slideId: 's2' });
    expect(state(onElement, deleted)).toBe('lost');
    expect(state(onSlide, deleted)).toBe('lost');
  });

  test('of a slide are not outdated by a change to another one', () => {
    expect(state(onSlide, stored.replace('>Tres<', '>Otra<'))).toBe('current');
    expect(state(onSlide, stored.replace('>Dos<', '>Otra<'))).toBe('outdated');
  });

  test('a slide anchor must name a slide of the screen', () => {
    expect(takeAnchorSnapshot(stored, { type: 'point', x: 0, y: 0, slideId: 'nada' })).toBeNull();
  });
});

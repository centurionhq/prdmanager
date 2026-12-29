/** Hostile decks: the work stays linear, and a slide the parser had to close is not spliced (WO-1043). */
import { describe, expect, test } from 'vitest';
import { withoutNotes } from '../../src/design/deck.js';
import { applyDeckOperation } from '../../src/design/slide-operations.js';

const page = (body: string): string => `<!doctype html><html><head></head><body>\n${body}\n</body></html>\n`;
const took = (work: () => unknown): number => {
  const from = performance.now();
  work();
  return performance.now() - from;
};

describe('a hostile deck', () => {
  test('with thousands of notes or slides is cut in one pass', () => {
    const notes = page(`<section class="slide" id="a">${'<aside class=notes></aside>'.repeat(19_000)}${' '.repeat(400_000)}</section>`);
    const many = page(Array.from({ length: 9_000 }, (_, at) => `<section class=slide id=s${at}>${'x'.repeat(60)}</section>`).join(''));

    expect(took(() => expect(withoutNotes(notes)).not.toContain('<aside'))).toBeLessThan(2_000);
    expect(took(() => applyDeckOperation(many, { kind: 'move', slideId: 's0', to: 9_000 }))).toBeLessThan(2_000);
  });

  test('with a slide that is never closed is not changed', () => {
    const open = page('<section class="slide" id="a">uno</section>\n<section class="slide" id="b">dos');

    expect(() => applyDeckOperation(open, { kind: 'delete', slideId: 'b' })).toThrow(expect.objectContaining({ code: 'unsafe_source' }));
  });
});

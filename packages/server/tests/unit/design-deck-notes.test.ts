/** WO-1041 (SDD-154 F5-20): the speaker's notes never reach the frame a deck is shown in. */
import { describe, expect, test } from 'vitest';
import { withoutNotes } from '../../src/design/deck.js';

const page = (body: string) => `<!doctype html><html lang="es"><head><meta charset="utf-8"></head><body>${body}</body></html>\n`;

describe('withoutNotes', () => {
  test('takes every notes element out and leaves the rest byte for byte', () => {
    const source = page('<section class="slide" id="s1"><h2>A</h2><aside class="notes">secreto <aside class="notes">uno</aside></aside></section>\n<section class="slide" id="s2"><div><aside class="x notes">dos</aside>fin</div></section><aside class="notes">tres</aside>');
    expect(withoutNotes(source)).toBe(page('<section class="slide" id="s1"><h2>A</h2></section>\n<section class="slide" id="s2"><div>fin</div></section>'));
  });

  test('keeps a page without notes as it is', () => {
    const source = page('<section class="slide" id="s1"><aside class="notice">x</aside></section>');
    expect(withoutNotes(source)).toBe(source);
  });
});

/** A design as a PDF, a slide per page (SDD-155; WO-1067). Skipped where the machine cannot isolate a browser. */
import { describe, expect, test } from 'vitest';
import { ExportError } from '../../src/export/html.js';
import { exportDesignPdf } from '../../src/export/pdf.js';
import { createRenderService } from '../../src/render/service.js';
import { pdfPages, pdfPageSize } from '../helpers/export.js';

const renderer = createRenderService();
const canIsolate = await renderer.available();

const slide = (id: string, body: string) => `<section class="slide" id="${id}">${body}</section>`;
// Laid out as the deck skill's seed: a grid body with gaps, slides that shrink, and notes.
const deck = (slides: string, css = '') =>
  new Map([['index.html', `<!doctype html><html><head><style>body{display:grid;gap:24px;padding:16px;justify-items:center}.slide{width:min(80rem,100%);aspect-ratio:16/9;display:grid;align-content:center}.notes{display:none}@page{size:16in 9in}${css}</style></head><body>${slides}</body></html>`]]);
const draw = (files: Map<string, string>, kind: 'deck' | 'document' | 'landing' = 'deck') => exportDesignPdf(renderer, { files, images: new Map(), tokensCss: null, kind });

describe.skipIf(!canIsolate)('pdf export (WO-1067)', () => {
  test('one page per slide, in order, 1280 by 720, without the speaker notes', async () => {
    const { content, notes } = await draw(deck(slide('a', '<h1>Primera</h1><aside class="notes">secreto uno</aside>') + slide('b', '<h2>Segunda</h2>') + slide('c', '<h2>Tercera</h2>')));

    expect(pdfPages(content)).toEqual(['Primera', 'Segunda', 'Tercera']);
    expect(pdfPageSize(content)).toEqual([960, 540]);
    expect(notes).toEqual([]);
  }, 90_000);

  test('the design cannot add, stretch or break pages', async () => {
    const hostile = '.slide{height:4000px!important;transform:scale(9)!important}.slide:first-of-type{break-before:page}html{height:50000px}@media print{body{zoom:3}.slide{position:fixed!important}}';
    const files = deck(`<p>fuera</p>${slide('a', '<h1>Primera</h1>')}<script>for(;;){}</script>${slide('b', '<h2>Segunda</h2><img src="https://evil.test/p.png">')}`, hostile);

    const { content } = await draw(files);

    expect(pdfPages(content)).toEqual(['Primera', 'Segunda']);
    expect(content.toString('latin1')).not.toContain('evil.test');
  }, 90_000);

  test('a document is printed on as many pages as it takes, and the other screens are said to be left out', async () => {
    const long = Array.from({ length: 120 }, (_, n) => `<p>Renglón ${n}</p>`).join('');
    const files = new Map([['index.html', `<html><body>${long}</body></html>`], ['otra.html', '<p>x</p>']]);

    const { content, notes } = await draw(files, 'document');

    const pages = pdfPages(content);
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.join(' ')).toContain('Renglón 119');
    expect(pdfPageSize(content)[0]).toBeCloseTo(595, 0);
    expect(notes.join(' ')).toMatch(/index\.html/);
  }, 90_000);

  test('a deck without slides is refused', async () => {
    await expect(draw(new Map([['index.html', '<p>nada</p>']]))).rejects.toMatchObject(new ExportError('no_slides'));
  });
});

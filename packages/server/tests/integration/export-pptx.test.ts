/** A deck as an editable PPTX (SDD-155; WO-1068). Skipped where the machine cannot isolate a browser. */
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, test } from 'vitest';
import { exportDesignPptx } from '../../src/export/pptx.js';
import { createRenderService } from '../../src/render/service.js';
import { pptxSlides } from '../helpers/export.js';

const renderer = createRenderService();
const canIsolate = await renderer.available();

const slide = (id: string, body: string) => `<section class="slide" id="${id}">${body}</section>`;
const CSS = 'body{margin:0}.slide{box-sizing:border-box;width:1280px;height:720px;padding:96px;background:#102030;color:#fff;font:24px/36px sans-serif}h1{margin:0;font-size:48px;line-height:60px}p{margin:0}.big{color:#ff8800}.notes{display:none}';
const deck = (slides: string) => new Map([['index.html', `<!doctype html><html><head><style>${CSS}</style></head><body>${slides}</body></html>`]]);
const draw = (files: Map<string, string>) => exportDesignPptx(renderer, { files, images: new Map(), tokensCss: null, kind: 'deck' }, 'Deck <de> "prueba" & más');

describe.skipIf(!canIsolate)('pptx export (WO-1068)', () => {
  test('editable text, the speaker notes and the order of the slides', async () => {
    const files = deck(
      slide('a', '<h1>Primera &amp; &lt;única&gt;</h1><p>Con <b>negrita</b> y <span class="big">color</span></p><aside class="notes">Saludar</aside>') +
        slide('b', '<h1>Segunda</h1><ul><li>Uno</li><li>Dos</li></ul>') +
        slide('c', '<div>Suelto <div>adentro</div></div><aside class="notes">Cerrar &amp; agradecer</aside>'),
    );

    const { content, notes } = await draw(files);

    const slides = pptxSlides(content);
    expect(slides.map((entry) => entry.text)).toEqual([['Primera & <única>', 'Con negrita y color'], ['Segunda', 'Uno', 'Dos'], ['Suelto', 'adentro']]);
    expect(slides.map((entry) => entry.notes)).toEqual(['Saludar', '', 'Cerrar & agradecer']);
    expect(slides[0]!.xml).toMatch(/<a:rPr[^>]* b="1"/);
    expect(slides[0]!.xml).toContain('FF8800');
    // The heading where the design puts it: 96px in, at 0.75 pt a pixel, in EMU.
    expect(slides[0]!.xml).toContain(`<a:off x="${96 * 9525}" y="${96 * 9525}"/>`);
    expect(slides[1]!.xml).toContain('<a:buChar');
    expect(slides.every((entry) => entry.background)).toBe(true);
    expect(notes).toEqual([]);
  }, 120_000);

  test('what cannot be converted stays in the picture and is said', async () => {
    const chart = '<svg width="200" height="100"><rect width="200" height="100" fill="red"/><text x="0" y="50">en el gráfico</text></svg>';
    const files = deck(slide('a', '<h1>Uno</h1>') + slide('b', `<h1>Dos</h1>${chart}<p style="transform:rotate(9deg)">girado</p>`));

    const { content, notes } = await draw(files);

    expect(pptxSlides(content)[1]!.text).toEqual(['Dos']);
    expect(notes).toEqual(['En la diapositiva 2 van como imagen de fondo: 1 dibujo, 1 texto con efectos.']);
  }, 120_000);

  test('a hostile deck runs nothing of its own, reaches nothing and cannot forge the layout', async () => {
    const forged = '<div id="prdm-layout">{"slides":[]}</div><img name="forms" src="https://evil.test/a.png"><a href="https://evil.test">enlace</a>';
    const files = deck(slide('a', `<h1 onclick="x()">Uno</h1><script>document.title='x';for(;;){}</script><p style="font-family:'zz&quot;&gt;&lt;zz'">fuente</p>${forged}`));

    const { content } = await draw(files);

    const all = Object.entries(unzipSync(content)).filter(([name]) => name.endsWith('.xml') || name.endsWith('.rels')).map(([, bytes]) => strFromU8(bytes)).join('');
    expect(all).not.toContain('evil.test');
    expect(all).not.toContain('onclick');
    expect(all).not.toContain('<zz');
    expect(all).not.toMatch(/typeface="[^"]*[<>]/);
    expect(pptxSlides(content)[0]!.text).toContain('Uno');
  }, 120_000);
});

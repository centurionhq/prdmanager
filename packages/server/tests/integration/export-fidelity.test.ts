/**
 * How faithful the PDF and the PPTX of a reference deck are (SDD-155; WO-1069): the slides and their order,
 * their text, the speaker notes, and their pictures within a declared tolerance. Skipped where the machine
 * cannot isolate a browser or has no poppler to read the PDF back.
 */
import { existsSync, readFileSync } from 'node:fs';
import { beforeAll, describe, expect, test } from 'vitest';
import { atEndOfBody, DECK_CSS, deckScreen, exportDesignPdf, SLIDE, type DesignToDraw } from '../../src/export/pdf.js';
import { exportDesignPptx } from '../../src/export/pptx.js';
import { createRenderService } from '../../src/render/service.js';
import { decodePng, meanDifference, pdfPages, pdfPicture, pptxSlides, type Picture, type PptxSlide } from '../helpers/export.js';

/** Mean difference of a channel, of 255: the PDF is rasterized by another engine, so edges differ. */
const PDF_TOLERANCE = 6;

const renderer = createRenderService();
const canCompare = (await renderer.available()) && existsSync('/usr/bin/pdftoppm') && existsSync('/usr/bin/pdftotext');

const design: DesignToDraw = {
  files: new Map([['index.html', readFileSync(new URL('../unit/fixtures/deck/reference.html', import.meta.url), 'utf8')]]),
  images: new Map(),
  tokensCss: null,
  kind: 'deck',
};
const TEXTS = [
  ['Revisión trimestral', 'Las órdenes se atrasan sin aviso', 'Equipo de planta'],
  ['Tres causas explican el atraso', 'Nadie recibe el aviso', 'La revisión espera una semana', 'El importador se detiene'],
  ['Seis días sin atender', 'Antes del aviso', 'Después del aviso'],
];
const NOTES = ['Abrir con el número de atrasadas.', 'Una causa por vez.', ''];

describe.skipIf(!canCompare)('fidelity of a deck exported to PDF and PPTX (WO-1069)', () => {
  let pdf: Buffer;
  let slides: PptxSlide[];
  let shown: Picture[];

  beforeAll(async () => {
    pdf = (await exportDesignPdf(renderer, design)).content;
    slides = pptxSlides((await exportDesignPptx(renderer, design, 'Referencia')).content);
    // Each slide as the browser shows it, text and all: what both files are compared with.
    const { html } = deckScreen(design);
    shown = [];
    for (let n = 1; n <= TEXTS.length; n += 1) {
      const only = `<style>${DECK_CSS}\nbody > section.slide:not(:nth-of-type(${n})) { display:none!important }</style>`;
      shown.push(decodePng(await renderer.png({ html: atEndOfBody(html, only), ...SLIDE })));
    }
  }, 180_000);

  test('the same slides in the same order, with the same text', () => {
    const pages = pdfPages(pdf);
    expect(pages).toHaveLength(TEXTS.length);
    expect(slides).toHaveLength(TEXTS.length);
    TEXTS.forEach((texts, index) => {
      for (const text of texts) expect(pages[index]).toContain(text);
      expect(slides[index]!.text).toEqual(texts);
    });
  });

  test('the speaker notes are in the PPTX and nowhere on a page', () => {
    expect(slides.map((slide) => slide.notes)).toEqual(NOTES);
    expect(pdfPages(pdf).join(' ')).not.toContain('Una causa por vez');
  });

  test('each page of the PDF looks like its slide, within the tolerance', () => {
    shown.forEach((picture, index) => expect(meanDifference(pdfPicture(pdf, index + 1), picture)).toBeLessThan(PDF_TOLERANCE));
    // The tolerance tells one slide from another.
    expect(meanDifference(pdfPicture(pdf, 1), shown[1]!)).toBeGreaterThan(PDF_TOLERANCE * 4);
  });

  test('the picture behind each PPTX slide is that slide without its editable text', () => {
    shown.forEach((picture, index) => {
      const background = decodePng(slides[index]!.background!);
      const changed: number[] = [];
      for (let at = 0; at < picture.pixels.length; at += 3) if (picture.pixels[at] !== background.pixels[at]) changed.push(at / 3);
      expect(changed.length).toBeGreaterThan(500);
      // Only where there was text does it differ, and there it is the plain colour behind.
      expect(changed.length).toBeLessThan(picture.width * picture.height * 0.08);
    });
    const cover = decodePng(slides[0]!.background!);
    for (let at = 0; at < cover.pixels.length; at += 3) if (cover.pixels[at] !== 0x16) throw new Error(`text left on the cover at pixel ${at / 3}`);
  });
});

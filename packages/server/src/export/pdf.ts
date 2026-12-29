/**
 * A design as a PDF (SDD-155; WO-1067): a deck, a slide per page at 1280×720; anything else, its first screen
 * on as many pages as it takes. The page printed is the sanitized one of the HTML export, with our rules after
 * the design's own, so the design cannot decide how many pages there are, and it only ever runs isolated.
 */
import { DECK_MAX_SLIDES, DECK_SLIDE_CLASS, type DesignKind } from '@prdm/contracts';
import { readDeck, withoutNotes, type SourceSlide } from '../design/deck.js';
import type { RenderService } from '../render/service.js';
import { entryScreen, ExportError, screensOf, standaloneScreen, type DesignFiles, type DesignImages } from './html.js';

export const SLIDE = { width: 1280, height: 720 } as const;

export interface DesignToDraw {
  files: DesignFiles;
  images: DesignImages;
  tokensCss: string | null;
  kind: DesignKind;
}

const SLIDES = `body > section.${DECK_SLIDE_CLASS}`;
const SIZE = `width:${SLIDE.width}px!important;height:${SLIDE.height}px!important`;

/** Every slide at its size and in its place, whatever the design says; the design keeps how a slide lays out. */
export const DECK_CSS = [
  `@page { size: ${SLIDE.width}px ${SLIDE.height}px; margin: 0 }`,
  `html, body { display:block!important; margin:0!important; padding:0!important; border:0!important; width:${SLIDE.width}px!important; height:auto!important; min-height:0!important; max-height:none!important; overflow:visible!important; transform:none!important; zoom:1!important; columns:auto!important }`,
  `body > :not(section.${DECK_SLIDE_CLASS}), body::before, body::after { display:none!important }`,
  `${SLIDES} { ${SIZE}; min-width:0!important; min-height:0!important; max-width:none!important; max-height:none!important; box-sizing:border-box!important; margin:0!important; border-radius:0!important; position:relative!important; inset:auto!important; float:none!important; transform:none!important; translate:none!important; scale:none!important; rotate:none!important; zoom:1!important; opacity:1!important; visibility:visible!important; overflow:hidden!important; contain:paint; break-before:auto!important; break-inside:avoid!important; break-after:page!important }`,
  `${SLIDES}:last-of-type { break-after:auto!important }`,
  `aside.notes { display:none!important }`,
  `* { -webkit-print-color-adjust:exact!important; print-color-adjust:exact!important }`,
].join('\n');

/** A document's paper, which its own `@page` overrides. */
const PAPER_CSS = '@page { size: A4; margin: 0 }\n* { -webkit-print-color-adjust:exact; print-color-adjust:exact }';

/** `markup` as the last thing of the body: the serializer's own closing tag is the last one written. */
export function atEndOfBody(html: string, markup: string): string {
  const at = html.lastIndexOf('</body>');
  if (at < 0) throw new ExportError('design_too_complex');
  return `${html.slice(0, at)}${markup}${html.slice(at)}`;
}

/** The deck's screen as it stands alone, without speaker notes, and its slides with theirs. */
export function deckScreen({ files, images, tokensCss }: Omit<DesignToDraw, 'kind'>): { html: string; slides: SourceSlide[] } {
  const html = standaloneScreen(files, entryScreen(files), images, tokensCss);
  const slides = readDeck(html);
  if (slides.length === 0) throw new ExportError('no_slides');
  if (slides.length > DECK_MAX_SLIDES) throw new ExportError('too_many_slides');
  return { html: withoutNotes(html), slides };
}

function printable(design: DesignToDraw): { html: string; notes: string[] } {
  if (design.kind === 'deck') return { html: atEndOfBody(deckScreen(design).html, `<style>${DECK_CSS}</style>`), notes: [] };
  const entry = entryScreen(design.files);
  const html = standaloneScreen(design.files, entry, design.images, design.tokensCss).replace('<head>', `<head><style>${PAPER_CSS}</style>`);
  const others = screensOf(design.files).length - 1;
  return { html, notes: others > 0 ? [`El PDF es de la pantalla ${entry}; las otras ${others} pantallas del diseño no van.`] : [] };
}

export async function exportDesignPdf(renderer: RenderService, design: DesignToDraw, signal?: AbortSignal): Promise<{ content: Buffer; notes: string[] }> {
  const { html, notes } = printable(design);
  return { content: await renderer.pdf({ html }, signal), notes };
}

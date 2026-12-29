/**
 * A screen with what the person drew on it, as an image (SDD-155, R11.4; WO-1074). It is for people: the model
 * sees no pictures and keeps receiving the marks in words. The page is the sanitized one of the HTML export
 * with our drawing over it, and it is only ever drawn isolated.
 */
import { DECK_SLIDE_CLASS, type AnnotationCapture, type DesignKind } from '@prdm/contracts';
import { escapeHtml } from '../email/sanitize.js';
import type { RenderService } from '../render/service.js';
import { standaloneScreen, type DesignFiles, type DesignImages } from './html.js';
import { atEndOfBody } from './pdf.js';

type Mark = AnnotationCapture['marks'][number];
interface Size {
  width: number;
  height: number;
}

/** `--paro`, as the board draws the marks. */
const INK = '#b8322a';
// Inline and `!important`: the design's stylesheet cannot hide or move what was drawn.
const style = (rules: string): string => `style="${rules.split(';').map((rule) => `${rule}!important`).join(';')}"`;
const line = `fill:none;stroke:${INK};stroke-width:3;opacity:1;visibility:visible;display:inline`;
const solid = `fill:${INK};stroke:none;opacity:1;visibility:visible;display:inline`;
const words = 'fill:#ffffff;stroke:none;font:700 14px sans-serif;opacity:1;visibility:visible;display:inline';
const caption = `fill:${INK};stroke:#ffffff;stroke-width:4;paint-order:stroke;font:600 16px sans-serif;opacity:1;visibility:visible;display:inline`;

function arrowHead({ from, to }: Mark): string {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const wing = (turn: number) => `${to.x - 16 * Math.cos(angle + turn)},${to.y - 16 * Math.sin(angle + turn)}`;
  return `<polygon points="${to.x},${to.y} ${wing(0.45)} ${wing(-0.45)}" ${style(solid)}/>`;
}

function drawing(mark: Mark): string {
  const { from, to, tool, number, note } = mark;
  const shape =
    tool === 'rect'
      ? `<rect x="${Math.min(from.x, to.x)}" y="${Math.min(from.y, to.y)}" width="${Math.abs(to.x - from.x)}" height="${Math.abs(to.y - from.y)}" ${style(line)}/>`
      : tool === 'arrow'
        ? `<line x1="${from.x}" y1="${from.y}" x2="${to.x}" y2="${to.y}" ${style(line)}/>${arrowHead(mark)}`
        : '';
  const x = tool === 'rect' ? Math.min(from.x, to.x) : from.x;
  const y = tool === 'rect' ? Math.min(from.y, to.y) : from.y;
  const badge = `<circle cx="${x}" cy="${y}" r="12" ${style(solid)}/><text x="${x}" y="${y + 5}" text-anchor="middle" ${style(words)}>${number}</text>`;
  return `${shape}${badge}${note ? `<text x="${x + 18}" y="${y + 6}" ${style(caption)}>${escapeHtml(note)}</text>` : ''}`;
}

/** `html` with the marks drawn over it. */
export function annotatedPage(html: string, marks: readonly Mark[], { width, height }: Size): string {
  const over = style(`position:fixed;left:0;top:0;width:${width}px;height:${height}px;margin:0;padding:0;transform:none;z-index:2147483647;display:block;opacity:1;visibility:visible`);
  return atEndOfBody(html, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" ${over}>${marks.map(drawing).join('')}</svg>`);
}

export async function captureAnnotations(
  renderer: RenderService,
  source: { design: { kind: DesignKind }; files: DesignFiles; images: DesignImages; tokensCss: string | null },
  { path, slide, width, height, marks }: AnnotationCapture,
): Promise<Buffer> {
  const deck = source.design.kind === 'deck';
  const screen = standaloneScreen(source.files, path, source.images, source.tokensCss, deck);
  // The board showed that slide alone, and the marks are placed over it. The id is one the schema bounds.
  const html = deck && slide ? atEndOfBody(screen, `<style>body > section.${DECK_SLIDE_CLASS}:not(#${slide}){display:none!important}</style>`) : screen;
  return renderer.png({ html: annotatedPage(html, marks, { width, height }), width, height });
}

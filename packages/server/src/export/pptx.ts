/**
 * A deck as PPTX (SDD-155; WO-1068): a slide per slide, in order, with the speaker notes. Its text is editable,
 * in boxes where the design puts it; everything else of the slide is a picture behind them, and what had text
 * or drawings of its own that stayed in the picture is said.
 *
 * Where the text is can only be known by laying the page out, so a script of ours, the only one the page's
 * policy lets run, reads it inside the isolated renderer. The design brings no script (the sanitizer removes
 * them all) and what comes back is bounded and checked before anything is made of it.
 */
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import type PptxModule from 'pptxgenjs';
import { z } from 'zod';
import type { RenderService } from '../render/service.js';
import { ExportError, POLICY } from './html.js';
import { LAYOUT_SCRIPT } from './pptx-layout.js';
import { atEndOfBody, DECK_CSS, deckScreen, SLIDE, type DesignToDraw } from './pdf.js';

// Its ES build is not marked as one; the CommonJS one is. Required when a deck is made, not before (SDD-174).
const require = createRequire(import.meta.url);
type Deck = InstanceType<typeof PptxModule.default>;

/** What the pictures of one deck may weigh together. */
const MAX_PICTURE_BYTES = 40 * 1024 * 1024;
/**
 * What all the drawings of one deck may take together. Each has its own deadline, but there are as many as
 * slides, and every organization's exports wait in the same line.
 */
const DECK_DEADLINE_MS = 5 * 60_000;
const INCH = 96;
const POINTS_PER_PIXEL = 0.75;

const measure = z.number().finite().min(-10_000).max(20_000);
const runSchema = z.object({
  text: z.string().max(5_000),
  font: z.string().max(200),
  size: z.number().min(1).max(1_000),
  color: z.string().regex(/^[0-9A-F]{6}$/),
  bold: z.boolean(),
  italic: z.boolean(),
  underline: z.boolean(),
  breakLine: z.boolean(),
});
const boxSchema = z.object({
  x: measure,
  y: measure,
  w: measure,
  h: measure,
  align: z.enum(['left', 'center', 'right', 'justify']),
  lineHeight: z.number().min(0).max(2_000),
  bullet: z.enum(['none', 'bullet', 'number']),
  number: z.number().int().min(1).max(10_000),
  runs: z.array(runSchema).min(1).max(500),
});
const slideSchema = z.object({ boxes: z.array(boxSchema).max(300), flat: z.record(z.string().max(20), z.number().int().min(0).max(10_000)) });
const layoutSchema = z.object({ slides: z.array(slideSchema).max(100) });
type Slide = z.infer<typeof slideSchema>;
type Box = z.infer<typeof boxSchema>;

/** The deck's page with our script after it: reading every slide, or showing only the one to be pictured. */
function scripted(html: string, nonce: string, show: number): string {
  const policy = POLICY.replace(`default-src 'none';`, `default-src 'none'; script-src 'nonce-${nonce}';`);
  const script = `<script nonce="${nonce}">(${LAYOUT_SCRIPT})(${JSON.stringify(nonce)}, ${show});</script>`;
  return atEndOfBody(html.replace(POLICY, () => policy), `<style>${DECK_CSS}</style>${script}`);
}

async function readLayout(renderer: RenderService, html: string, signal: AbortSignal): Promise<Slide[]> {
  const nonce = randomBytes(18).toString('base64url');
  const tree = await renderer.dom({ html: scripted(html, nonce, -1), ...SLIDE }, signal);
  const opening = `<script id="${nonce}" type="application/json">`;
  const from = tree.indexOf(opening);
  const to = tree.indexOf('</script>', from);
  if (from < 0 || to < 0) throw new ExportError('design_too_complex');
  try {
    return layoutSchema.parse(JSON.parse(tree.slice(from + opening.length, to))).slides;
  } catch {
    throw new ExportError('design_too_complex');
  }
}

/** Nothing XML cannot hold. */
const clean = (text: string): string => text.replace(/\p{Surrogate}|[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/gu, '');
/** A font's name goes into an attribute as it is: only what a name is made of. */
const fontName = (font: string): string => font.replace(/[^\p{L}\p{N} _-]/gu, '').trim().slice(0, 60) || 'Arial';

function addBox(slide: ReturnType<Deck['addSlide']>, box: Box): void {
  const indent = box.bullet === 'none' ? 0 : box.runs[0]!.size * 1.5;
  const runs = box.runs.map((run, index) => ({
    text: clean(run.text),
    options: {
      fontFace: fontName(run.font),
      fontSize: Math.round(run.size * POINTS_PER_PIXEL * 10) / 10,
      color: run.color,
      bold: run.bold,
      italic: run.italic,
      ...(run.underline ? { underline: { style: 'sng' as const } } : {}),
      breakLine: run.breakLine,
      ...(index === 0 && box.bullet !== 'none'
        ? { bullet: { indent: indent * POINTS_PER_PIXEL, ...(box.bullet === 'number' ? { type: 'number' as const, numberStartAt: box.number } : {}) } }
        : {}),
    },
  }));
  slide.addText(runs, {
    x: (box.x - indent) / INCH,
    y: box.y / INCH,
    w: (box.w + indent) / INCH,
    h: box.h / INCH,
    margin: 0,
    align: box.align,
    valign: 'top',
    isTextBox: true,
    ...(box.lineHeight > 0 ? { lineSpacing: Math.round(box.lineHeight * POINTS_PER_PIXEL * 10) / 10 } : {}),
  });
}

function flattened(slide: Slide, number: number): string[] {
  const kept = Object.entries(slide.flat)
    .filter(([, count]) => count > 0)
    .map(([kind, count]) => {
      const [one, many] = FLAT[kind] ?? FLAT.texto!;
      return `${count} ${count === 1 ? one : many}`;
    });
  return kept.length === 0 ? [] : [`En la diapositiva ${number} van como imagen de fondo: ${kept.join(', ')}.`];
}

const FLAT: Readonly<Record<string, readonly [string, string]>> = {
  dibujo: ['dibujo', 'dibujos'],
  imagen: ['imagen', 'imágenes'],
  control: ['control de formulario', 'controles de formulario'],
  texto: ['texto con efectos', 'textos con efectos'],
};

export async function exportDesignPptx(
  renderer: RenderService,
  design: DesignToDraw,
  title: string,
  signal?: AbortSignal,
  { deadlineMs = DECK_DEADLINE_MS }: { deadlineMs?: number } = {},
): Promise<{ content: Buffer; notes: string[] }> {
  const deadline = AbortSignal.timeout(deadlineMs);
  try {
    return await buildPptx(renderer, design, title, signal ? AbortSignal.any([signal, deadline]) : deadline);
  } catch (error: unknown) {
    if (deadline.aborted && !signal?.aborted) throw new ExportError('export_too_slow');
    throw error;
  }
}

async function buildPptx(renderer: RenderService, design: DesignToDraw, title: string, signal: AbortSignal): Promise<{ content: Buffer; notes: string[] }> {
  const { html, slides: source } = deckScreen(design);
  const layout = await readLayout(renderer, html, signal);
  if (layout.length !== source.length) throw new ExportError('design_too_complex');

  const PptxGenJS = require('pptxgenjs') as typeof PptxModule.default;
  const deck = new PptxGenJS();
  deck.defineLayout({ name: 'DECK', width: SLIDE.width / INCH, height: SLIDE.height / INCH });
  deck.layout = 'DECK';
  deck.title = clean(title).replace(/[<>&"']/g, ' ');
  let weight = 0;
  const notes: string[] = [];
  for (const [index, measured] of layout.entries()) {
    const picture = await renderer.png({ html: scripted(html, randomBytes(18).toString('base64url'), index), ...SLIDE }, signal);
    weight += picture.length;
    if (weight > MAX_PICTURE_BYTES) throw new ExportError('export_too_large');
    const slide = deck.addSlide();
    slide.background = { data: `image/png;base64,${picture.toString('base64')}` };
    for (const box of measured.boxes) addBox(slide, box);
    const said = clean(source[index]!.notes);
    if (said) slide.addNotes(said);
    notes.push(...flattened(measured, index + 1));
  }
  const content = (await deck.write({ outputType: 'nodebuffer', compression: true })) as Buffer;
  return { content, notes: notes.slice(0, 100) };
}

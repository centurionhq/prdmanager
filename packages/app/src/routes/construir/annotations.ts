/**
 * What the person marks on a screen (SDD-142, WO-962; PRD-046 R11.4) and the words for it: the model sees no
 * pictures, so each mark is told by the element under it. Those names come from the screen, which is untrusted:
 * nothing in them can close the block or pose as part of it.
 */
import type { AnnotationCapture, ConstruirTarget } from '@prdm/contracts';
import { elementNoun } from './design-work.js';
import type { Layer } from './element/design-layers.js';
import { designMessages } from './design.messages.js';

export type MarkTool = 'rect' | 'arrow' | 'text';

export interface Point {
  readonly x: number;
  readonly y: number;
}

/** `from` and `to` are in the screen's own pixels, so a mark stays put while the board moves. */
export interface Mark {
  readonly id: number;
  readonly designId: string;
  readonly title: string;
  readonly path: string;
  /** The slide of a deck it is on: they all share one file. */
  readonly slide?: MarkedSlide;
  readonly tool: MarkTool;
  readonly from: Point;
  readonly to: Point;
  /** How large the screen was when it was marked. */
  readonly size?: ScreenSize;
  /** The element under it, in words; for an arrow, the one it starts on. */
  readonly over: string;
  /** The one an arrow points at. */
  readonly into?: string;
  readonly note?: string;
}

export interface MarkedSlide {
  readonly id: string;
  readonly number: number;
}

export interface ScreenSize {
  readonly width: number;
  readonly height: number;
}

export interface Placed {
  readonly elementId: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export const MARKS_MAX = 30;
const NAME_MAX = 60;
export const NOTE_MAX = 200;
/** A drag shorter than this is a click. */
const DRAG_MIN = 8;

/** The words a label quotes, in any language's quotes. */
const QUOTED = /[«“「](.*)[»”」]$/s;

/** No bracket or quote, which is what delimits the block and the names, and no line break. */
const plain = (text: string, max: number): string => text.replace(/[[\]«»“”「」·\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

function nameOf(layer: Layer | undefined): string {
  const t = designMessages();
  if (!layer) return t.emptyZone;
  const words = plain(QUOTED.exec(layer.label)?.[1] ?? '', NAME_MAX);
  const noun = elementNoun(layer.label);
  const { the } = t.nouns[noun === 'element' ? 'container' : noun];
  return words === '' ? the : `${the} ${t.quoted(words)}`;
}

const contains = (rect: Placed, { x, y }: Point): boolean => x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height;
const area = (rect: Pick<Placed, 'width' | 'height'>): number => rect.width * rect.height;

/** The smallest element holding the point. */
function at(rects: readonly Placed[], point: Point): string | undefined {
  return rects.filter((rect) => contains(rect, point)).sort((a, b) => area(a) - area(b))[0]?.elementId;
}

/** The element a box is closest to being: what it overlaps of both, over what the two take together. */
function boxed(rects: readonly Placed[], from: Point, to: Point): string | undefined {
  const box = { x: Math.min(from.x, to.x), y: Math.min(from.y, to.y), width: Math.abs(to.x - from.x), height: Math.abs(to.y - from.y) };
  const score = (rect: Placed): number => {
    const width = Math.max(0, Math.min(box.x + box.width, rect.x + rect.width) - Math.max(box.x, rect.x));
    const height = Math.max(0, Math.min(box.y + box.height, rect.y + rect.height) - Math.max(box.y, rect.y));
    const shared = width * height;
    return shared === 0 ? 0 : shared / (area(box) + area(rect) - shared);
  };
  return rects.map((rect) => ({ rect, score: score(rect) })).filter((scored) => scored.score > 0).sort((a, b) => b.score - a.score)[0]?.rect.elementId;
}

export interface Screen {
  readonly designId: string;
  readonly title: string;
  readonly path: string;
  readonly slide?: MarkedSlide;
  readonly layers: readonly Layer[];
  readonly rects: readonly Placed[];
  readonly size?: ScreenSize;
}

/** `null` when what was done is not a mark: a box or an arrow that was not dragged, or too many already. */
export function drawn(marks: readonly Mark[], screen: Screen, tool: 'rect' | 'arrow', from: Point, to: Point): Mark | null {
  if (marks.length >= MARKS_MAX || Math.hypot(to.x - from.x, to.y - from.y) < DRAG_MIN) return null;
  const { designId, title, path, slide, rects, layers, size } = screen;
  const named = (id: string | undefined): string => nameOf(layers.find((layer) => layer.id === id));
  const base = { id: (marks.at(-1)?.id ?? 0) + 1, designId, title, path, ...(slide ? { slide } : {}), tool, from, to, ...(size ? { size } : {}) };
  return tool === 'rect' ? { ...base, over: named(boxed(rects, from, to)) } : { ...base, over: named(at(rects, from)), into: named(at(rects, to)) };
}

/** A note goes on the box it falls in; anywhere else it is a mark of its own. */
export function noted(marks: readonly Mark[], screen: Screen, point: Point, text: string): readonly Mark[] {
  const note = plain(text, NOTE_MAX);
  if (note === '') return marks;
  const { designId, title, path, slide, rects, layers, size } = screen;
  const holder = marks.findLast(
    (mark) => onScreen(mark, screen) && mark.tool === 'rect' && contains({ elementId: '', x: Math.min(mark.from.x, mark.to.x), y: Math.min(mark.from.y, mark.to.y), width: Math.abs(mark.to.x - mark.from.x), height: Math.abs(mark.to.y - mark.from.y) }, point),
  );
  if (holder) return marks.map((mark) => (mark === holder ? { ...mark, note } : mark));
  if (marks.length >= MARKS_MAX) return marks;
  const over = nameOf(layers.find((layer) => layer.id === at(rects, point)));
  return [...marks, { id: (marks.at(-1)?.id ?? 0) + 1, designId, title, path, ...(slide ? { slide } : {}), tool: 'text', from: point, to: point, over, note, ...(size ? { size } : {}) }];
}

const SHAPES: Readonly<Record<MarkTool, (mark: Mark) => string>> = {
  rect: ({ over }) => designMessages().shapeRect(over),
  arrow: ({ over, into }) => designMessages().shapeArrow(over, into!),
  text: ({ over }) => designMessages().shapeText(over),
};

const screenKey = (mark: Pick<Mark, 'designId' | 'path' | 'slide'>): string => `${mark.designId}:${mark.path}:${mark.slide?.id ?? ''}`;

/** Whether a mark was made on that screen; a slide of a deck is a screen of its own. */
export const onScreen = (mark: Mark, screen: Pick<Screen, 'designId' | 'path' | 'slide'>): boolean => screenKey(mark) === screenKey(screen);

/** What a marked screen is called in words. */
const screenName = ({ path, slide }: Mark): string => (slide ? designMessages().slide(slide.number) : plain(path, NAME_MAX));

/** Screen by screen, in the order they were first marked, numbered as `numbered` numbers them. */
export function numbered(marks: readonly Mark[]): readonly (Mark & { readonly number: number })[] {
  const screens = [...new Set(marks.map(screenKey))];
  return screens.flatMap((key) => marks.filter((mark) => screenKey(mark) === key)).map((mark, index) => ({ ...mark, number: index + 1 }));
}

const severalDesigns = (marks: readonly Mark[]): boolean => new Set(marks.map((mark) => mark.designId)).size > 1;

/** What the person reads before sending, and what is sent. */
export function describeMarks(marks: readonly Mark[]): string {
  const several = severalDesigns(marks);
  let screen = '';
  return numbered(marks)
    .flatMap((mark) => {
      const heading = screenKey(mark) === screen ? [] : [several ? designMessages().screenOfDesign(screenName(mark), plain(mark.title, NAME_MAX)) : screenName(mark)];
      screen = screenKey(mark);
      return [...heading, `${mark.number}. ${designMessages().noteLine(SHAPES[mark.tool](mark), mark.note)}`];
    })
    .join('\n');
}

export function annotationLabel(marks: readonly Mark[]): string {
  const screens = new Set(marks.map(screenKey)).size;
  const t = designMessages();
  const where = screens === 1 ? screenName(marks[0]!) : t.screens(screens);
  return t.marksLabel(where, marks.length);
}

/** The server fences exactly this shape as data: see `agent/design-context.ts`. */
export function annotationSuffix(marks: readonly Mark[]): string {
  const titles = [...new Set(marks.map((mark) => plain(mark.title, NAME_MAX)))].join(', ');
  return `\n\n[Anotaciones sobre «${titles}»]\n${describeMarks(marks)}`;
}

export function annotationTarget(marks: readonly Mark[]): ConstruirTarget | undefined {
  return severalDesigns(marks) ? undefined : { designId: marks[0]!.designId };
}

/** What is drawn for people (WO-1074): one picture per marked screen, numbered as the words number them. */
export function captureShots(marks: readonly Mark[]): readonly AnnotationCapture[] {
  const shots = new Map<string, AnnotationCapture>();
  for (const mark of numbered(marks)) {
    const { designId, path, slide, tool, from, to, note, number, size } = mark;
    if (!size) continue;
    const key = screenKey(mark);
    const shot = shots.get(key) ?? { designId, path, ...(slide ? { slide: slide.id } : {}), width: Math.round(size.width), height: Math.round(size.height), marks: [] };
    shot.marks.push({ number, tool, from, to, ...(note ? { note } : {}) });
    shots.set(key, shot);
  }
  return [...shots.values()];
}

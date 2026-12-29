/**
 * What the floating bar knows of the picked element (SDD-163 B-10), read from the screen's source as the server
 * has it, not from what the frame says. `DOMParser` runs nothing and loads nothing. The rules of what can be
 * written again are the server's (`design/rich-text.ts`), which checks them anew.
 */
import { designElementIdSchema, type DesignTextRun } from '@prdm/contracts';
import { attribute, attributeNames, childrenOf, closest, findAllIn, findAllUnder, findIn, nextOf, parentOf, parseScreen, previousOf, tagOf, textOf, typeOf } from './screen-dom.js';

export type ElementKind = 'text' | 'button' | 'image' | 'container' | 'other';

export interface SourceElement {
  readonly tag: string;
  readonly kind: ElementKind;
  /** Its own id and those of what holds it, from the nearest outwards: a lock on any of them holds it. */
  readonly lineage: readonly string[];
  /** The ids of what it holds: a lock on one of them stops a change to it too. */
  readonly inside: readonly string[];
  /** For a list or one of its items: what turns into paragraph or title. */
  readonly listId: string | null;
  /** Its text as stretches of format; `null` when it holds structure that writing it again would lose. */
  readonly runs: readonly DesignTextRun[] | null;
  readonly alt: string;
  readonly href: string;
  readonly src: string;
  /** The elements it can change places with. */
  readonly previousId: string | null;
  readonly nextId: string | null;
}

export interface Range {
  readonly start: number;
  readonly end: number;
}

export interface Format {
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly underline?: boolean;
  /** `null` takes it away. */
  readonly color?: string | null;
  readonly href?: string | null;
}

export interface ColorToken {
  readonly name: string;
  readonly value: string;
}

const TEXT_TAGS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'ul', 'ol', 'span', 'blockquote', 'figcaption', 'label', 'small', 'strong', 'em', 'b', 'i', 'u', 'td', 'th']);
const CONTAINER_TAGS = new Set(['div', 'section', 'main', 'header', 'footer', 'nav', 'article', 'aside', 'form', 'fieldset', 'table', 'body']);
const PLAIN_FORMAT = new Set(['b', 'strong', 'i', 'em', 'u', 'br']);

const isInside = (href: string): boolean => href !== '' && !/[\u0000- \\:]/.test(href) && !href.startsWith('/');

const attributesOf = (element: Element): string[] => attributeNames(element).filter((name) => name !== 'data-cn-id');
const idOf = (element: Element | null): string | null => (element ? attribute(element, 'data-cn-id') : null);

function isFormat(node: Node): boolean {
  if (typeOf(node) === Node.TEXT_NODE) return true;
  if (!(node instanceof Element)) return false;
  if (!childrenOf(node).every(isFormat)) return false;
  const names = attributesOf(node);
  const tag = tagOf(node);
  if (PLAIN_FORMAT.has(tag)) return names.length === 0;
  if (names.length !== 1) return false;
  if (tag === 'a') return names[0] === 'href' && isInside(attribute(node, 'href')!);
  const style = attribute(node, 'style')?.trim() ?? '';
  return tag === 'span' && /^color\s*:[^;]*;?$/i.test(style);
}

const spaced = (text: string): string => text.replace(/[\t\n\f\r ]+/g, ' ');

const same = (a: DesignTextRun, b: DesignTextRun): boolean => a.bold === b.bold && a.italic === b.italic && a.underline === b.underline && a.color === b.color && a.href === b.href;

/**
 * A line break stays a stretch of its own while reading, so that it is never taken for a space. The list is built
 * in place: the screen is written by a model, and copying it per stretch would freeze the app.
 */
function joined(runs: readonly DesignTextRun[], keepBreaks = false): DesignTextRun[] {
  const all: DesignTextRun[] = [];
  for (const run of runs) {
    if (run.text === '') continue;
    const last = all.at(-1);
    if (last && same(last, run) && !(keepBreaks && (last.text === '\n' || run.text === '\n'))) all[all.length - 1] = { ...last, text: last.text + run.text };
    else all.push(run);
  }
  return all;
}

/** The color of a span that says nothing else. Cut by hand: a pattern that trims it backtracks over its spaces. */
function colorOf(span: Element): string {
  const declaration = (attribute(span, 'style') ?? '').trim().replace(/;$/, '');
  return declaration.slice(declaration.indexOf(':') + 1).trim();
}

function runsUnder(node: Node, marks: Omit<DesignTextRun, 'text'>): DesignTextRun[] {
  if (typeOf(node) === Node.TEXT_NODE) return [{ ...marks, text: spaced(textOf(node)) }];
  const element = node as Element;
  const tag = tagOf(element);
  if (tag === 'br') return [{ ...marks, text: '\n' }];
  const color = tag === 'span' ? colorOf(element) : undefined;
  const inner: Omit<DesignTextRun, 'text'> = {
    ...marks,
    ...(tag === 'b' || tag === 'strong' ? { bold: true } : {}),
    ...(tag === 'i' || tag === 'em' ? { italic: true } : {}),
    ...(tag === 'u' ? { underline: true } : {}),
    ...(tag === 'a' ? { href: attribute(element, 'href')! } : {}),
    ...(color ? { color } : {}),
  };
  return childrenOf(element).flatMap((child) => runsUnder(child, inner));
}

const SIBLING_NAMES: Readonly<Record<string, string>> = {
  h1: 'el título', h2: 'el título', h3: 'el título', h4: 'el título', h5: 'el título', h6: 'el título',
  p: 'el párrafo', a: 'el botón', button: 'el botón', img: 'la imagen', table: 'la tabla', ul: 'la lista', ol: 'la lista',
  li: 'el ítem', nav: 'la navegación', header: 'el encabezado', footer: 'el pie', section: 'la sección', form: 'el formulario',
};
/** As many places as the screen is asked about at once. */
const SIBLINGS_MAX = 60;

export interface Siblings {
  /** The elements it can change places with, in order. */
  readonly others: readonly { readonly id: string; readonly name: string }[];
  /** How many of them come before it. */
  readonly at: number;
}

export function siblingsOf(source: string, elementId: string): Siblings | null {
  if (!designElementIdSchema.safeParse(elementId).success) return null;
  const element = findIn(parseScreen(source), `[data-cn-id="${elementId}"]`);
  if (!element) return null;
  const walk = (next: (node: Element) => Element | null): { id: string; name: string }[] => {
    const found: { id: string; name: string }[] = [];
    for (let node = next(element); node && found.length < SIBLINGS_MAX; node = next(node)) {
      const id = idOf(node);
      if (id !== null) found.push({ id, name: SIBLING_NAMES[tagOf(node)] ?? 'el bloque' });
    }
    return found;
  };
  const before = walk(previousOf).reverse();
  return { others: [...before, ...walk(nextOf)], at: before.length };
}

function kindOf(element: Element): ElementKind {
  const tag = tagOf(element);
  if (tag === 'img') return 'image';
  if (tag === 'button' || tag === 'a') return 'button';
  if (TEXT_TAGS.has(tag)) return 'text';
  if (!CONTAINER_TAGS.has(tag)) return 'other';
  // A box that only holds words is edited as text.
  return tag === 'div' && childrenOf(element).every(isFormat) && textOf(element).trim() ? 'text' : 'container';
}

export function readElement(source: string, elementId: string): SourceElement | null {
  if (!designElementIdSchema.safeParse(elementId).success) return null;
  const element = findIn(parseScreen(source), `[data-cn-id="${elementId}"]`);
  if (!element) return null;
  const lineage: string[] = [];
  for (let node: Element | null = element; node; node = parentOf(node)) {
    const id = idOf(node);
    if (id !== null) lineage.push(id);
  }
  const tag = tagOf(element);
  const list = closest(element, 'ul, ol');
  const listed = tag === 'li' || tag === 'ul' || tag === 'ol';
  const children = childrenOf(element);
  return {
    tag,
    kind: kindOf(element),
    lineage,
    inside: findAllUnder(element, '[data-cn-id]').map((node) => idOf(node)!),
    listId: listed ? idOf(list) : null,
    runs: children.every(isFormat) ? joined(children.flatMap((child) => runsUnder(child, {})), true) : null,
    alt: attribute(element, 'alt') ?? '',
    href: attribute(element, 'href') ?? '',
    src: attribute(element, 'src') ?? '',
    previousId: idOf(previousOf(element)),
    nextId: idOf(nextOf(element)),
  };
}

/** The stretches cut at both ends of the range, saying which pieces are inside it. */
function cut(runs: readonly DesignTextRun[], { start, end }: Range): { run: DesignTextRun; inside: boolean }[] {
  let at = 0;
  return runs.flatMap((run) => {
    const from = at;
    at += run.text.length;
    const edges = [...new Set([from, Math.max(from, Math.min(at, start)), Math.max(from, Math.min(at, end)), at])];
    return edges.slice(1).map((to, i) => ({ run: { ...run, text: run.text.slice(edges[i]! - from, to - from) }, inside: edges[i]! >= start && to <= end }));
  });
}

export function formatRuns(runs: readonly DesignTextRun[], range: Range, format: Format): DesignTextRun[] {
  return joined(
    cut(runs, range).map(({ run, inside }) => {
      if (!inside) return run;
      const next = { ...run, ...format } as Record<string, unknown>;
      for (const key of ['bold', 'italic', 'underline', 'color', 'href']) if (next[key] === false || next[key] === null) delete next[key];
      return next as DesignTextRun;
    }),
  );
}

/** `runs` saying `text`: what changed takes the format of where it was written, the rest keeps its own. */
export function spliceRuns(runs: readonly DesignTextRun[], text: string): DesignTextRun[] {
  const before = runs.map((run) => run.text).join('');
  const shortest = Math.min(before.length, text.length);
  let start = 0;
  while (start < shortest && before[start] === text[start]) start += 1;
  let kept = 0;
  while (kept < shortest - start && before[before.length - 1 - kept] === text[text.length - 1 - kept]) kept += 1;
  if (start === before.length && start === text.length) return [...runs];
  const pieces = cut(runs, { start, end: before.length - kept });
  const inserted = text.slice(start, text.length - kept);
  // Where each piece starts, counted once: a hostile screen has thousands of them.
  const starts: number[] = [];
  pieces.reduce((total, piece) => (starts.push(total), total + piece.run.text.length), 0);
  // Typed over something, it looks like it; added, like what it follows.
  const written = (piece: (typeof pieces)[number]): boolean => piece.run.text !== '';
  const like = pieces.find((piece) => piece.inside && written(piece)) ?? pieces.findLast((piece, index) => written(piece) && starts[index]! < start) ?? pieces.find(written);
  const at = starts.findIndex((from) => from >= start);
  const head = at === -1 ? pieces : pieces.slice(0, at);
  const tail = at === -1 ? [] : pieces.slice(at).filter((piece) => !piece.inside);
  return joined([...head.map((piece) => piece.run), { ...like?.run, text: inserted }, ...tail.map((piece) => piece.run)]);
}

export function isAll(runs: readonly DesignTextRun[], range: Range, mark: 'bold' | 'italic' | 'underline'): boolean {
  return cut(runs, range).every(({ run, inside }) => !inside || run[mark] === true);
}

/** The custom properties of the design that are a plain color: what is offered first. */
export function colorTokens(sheets: readonly string[]): ColorToken[] {
  const found = new Map<string, string>();
  for (const sheet of sheets) {
    // A name only starts where no other one is running: otherwise a long run of dashes is tried from each dash.
    for (const [, name, value] of sheet.matchAll(/(?<![\w-])(--[\w-]+)\s*:\s*(#[0-9a-f]{3,8}|(?:rgb|hsl)a?\([\d\s.,%/]*\))\s*(?=[;}<]|$)/gi)) {
      if (!found.has(name!)) found.set(name!, value!);
    }
  }
  return [...found].slice(0, 12).map(([name, value]) => ({ name, value }));
}

/** How a screen of the design is named from another one. */
export function relativeTo(from: string, to: string): string {
  const here = from.split('/').slice(0, -1);
  const there = to.split('/');
  let shared = 0;
  while (shared < here.length && shared < there.length - 1 && here[shared] === there[shared]) shared += 1;
  return [...here.slice(shared).map(() => '..'), ...there.slice(shared)].join('/');
}

export const anchorsOf = (source: string): string[] =>
  findAllIn(parseScreen(source), 'body [id]')
    .map((node) => attribute(node, 'id')!)
    .filter((id) => /^[A-Za-z][\w-]{0,63}$/.test(id))
    .slice(0, 30);

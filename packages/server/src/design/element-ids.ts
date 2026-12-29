/**
 * Stable element ids (PRD-046 R9.6, SDD-141, WO-922). Every element a person can point at carries a
 * `data-cn-id`, so that editing, comments and the agent mean the same element. The ids are spliced into the
 * source, which is otherwise left byte for byte as it was, and carried over when a screen is written anew.
 */
import { randomBytes } from 'node:crypto';
import type { DefaultTreeAdapterTypes, Token } from 'parse5';
import { DESIGN_MARKUP_LIMITS, parseDesignHtml } from './parse.js';

export const ELEMENT_ID_ATTRIBUTE = 'data-cn-id';

const VALID_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** Nothing to point at: not shown, or a line break. */
const UNMARKED = new Set(['script', 'style', 'template', 'noscript', 'meta', 'link', 'title', 'base', 'br', 'wbr']);
const TEXT_SAMPLE = 200;

export interface SourceElement {
  /** `undefined` until the element is given one. */
  id: string | undefined;
  tag: string;
  element: DefaultTreeAdapterTypes.Element;
  /** Where it is written: offsets into the source. */
  location: Token.ElementLocation & { startTag: Token.Location };
  /** What it is recognised by when the screen is written again. */
  domId: string;
  className: string;
  text: string;
  structure: string;
}

const attribute = (element: DefaultTreeAdapterTypes.Element, name: string): string | undefined => element.attrs.find((candidate) => candidate.name === name)?.value;

/** The parser refuses a tag with too many attributes: the id is not what may tip one over. */
function hasRoom(element: DefaultTreeAdapterTypes.Element): boolean {
  const others = element.attrs.filter(({ name }) => name !== ELEMENT_ID_ATTRIBUTE).length;
  if (element.tagName !== 'body') return others < DESIGN_MARKUP_LIMITS.maxAttributesPerTag - 1;
  // `<html>` and `<body>` share one, smaller, allowance.
  const root = element.parentNode && 'attrs' in element.parentNode ? element.parentNode.attrs.length : 0;
  return others + root < DESIGN_MARKUP_LIMITS.maxRootAttributes - 1;
}

/** The elements of a screen that carry, or should carry, an id, in the order they are written. */
export function indexElements(source: string): SourceElement[] {
  const found = new Map<number, SourceElement>();

  const visit = (element: DefaultTreeAdapterTypes.Element, structure: string, inside: boolean): string => {
    const tag = element.tagName;
    const location = element.sourceCodeLocation;
    let entry: SourceElement | undefined;
    // The parser may make several elements of one tag while it repairs markup: the first one counts.
    if (inside && !UNMARKED.has(tag) && location?.startTag && !found.has(location.startTag.startOffset) && hasRoom(element)) {
      const id = attribute(element, ELEMENT_ID_ATTRIBUTE);
      entry = {
        id: id !== undefined && VALID_ID.test(id) ? id : undefined,
        tag,
        element,
        location: location as SourceElement['location'],
        domId: attribute(element, 'id') ?? '',
        className: attribute(element, 'class') ?? '',
        text: '',
        structure,
      };
      found.set(location.startTag.startOffset, entry);
    }
    let text = '';
    const counts = new Map<string, number>();
    for (const child of element.childNodes) {
      if ('value' in child) text += child.value.slice(0, TEXT_SAMPLE);
      else if ('tagName' in child) {
        const nth = (counts.get(child.tagName) ?? 0) + 1;
        counts.set(child.tagName, nth);
        // A drawing is one thing to point at.
        const markChildren = (inside || child.tagName === 'body') && tag !== 'svg';
        text += visit(child, `${structure}>${child.tagName}:${nth}`, markChildren);
      }
      text = text.slice(0, TEXT_SAMPLE * 2);
    }
    text = text.replace(/\s+/g, ' ').slice(0, TEXT_SAMPLE);
    if (entry) entry.text = text.trim() || (attribute(element, 'alt') ?? attribute(element, 'src') ?? attribute(element, 'aria-label') ?? attribute(element, 'name') ?? '');
    return text;
  };

  for (const node of parseDesignHtml(source, { sourceCodeLocationInfo: true }).childNodes) {
    if ('tagName' in node) visit(node, node.tagName, false);
  }
  return [...found.values()].sort((a, b) => a.location.startTag.startOffset - b.location.startTag.startOffset);
}

type Sign = (element: SourceElement) => string;

/** From the surest sign that two elements are the same one to the weakest. An empty key never matches. */
const SIGNS: readonly Sign[] = [
  ({ tag, domId }) => (domId && JSON.stringify([tag, domId])),
  ({ tag, className, text }) => (text && JSON.stringify([tag, className, text])),
  ({ tag, text }) => (text && JSON.stringify([tag, text])),
  ({ tag, className }) => (className && JSON.stringify([tag, className])),
  ({ structure, className }) => JSON.stringify([structure, className]),
];

const words = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];

/** Being in the same place says little: it also takes a class, a word in common, or being the body. */
function related(a: SourceElement, b: SourceElement): boolean {
  if (a.tag === 'body' || a.className !== '') return true;
  const known = new Set(words(a.text));
  return words(b.text).some((word) => known.has(word));
}

/** The elements that alone carry a key, by that key. */
function unique(elements: readonly SourceElement[], sign: (element: SourceElement) => string): Map<string, SourceElement> {
  const byKey = new Map<string, SourceElement | null>();
  for (const element of elements) {
    const key = sign(element);
    if (key) byKey.set(key, byKey.has(key) ? null : element);
  }
  return new Map([...byKey].filter((pair): pair is [string, SourceElement] => pair[1] !== null));
}

/** The ids of `previous` for the elements of `current` that are recognisably the same; never a guess between two. */
function carryOver(current: readonly SourceElement[], previous: readonly SourceElement[], given: Map<SourceElement, string>): void {
  const taken = new Set(given.values());
  for (const sign of SIGNS) {
    const before = unique(previous.filter((element) => element.id !== undefined && !taken.has(element.id)), sign);
    for (const [key, element] of unique(current.filter((candidate) => !given.has(candidate)), sign)) {
      const match = before.get(key);
      const id = match?.id;
      if (id === undefined || taken.has(id) || (sign === SIGNS.at(-1) && !related(match!, element))) continue;
      given.set(element, id);
      taken.add(id);
    }
  }
}

export interface AssignOptions {
  /** The same screen as it was, when this source was written anew. */
  previous?: string;
  createId?: () => string;
}

export interface AssignedIds {
  html: string;
  /** Ids of `previous` that no element has now: what pointed at them has to say so (R9.6). */
  lost: string[];
}

const randomId = (): string => `cn-${randomBytes(6).toString('hex')}`;

/** Where the attribute goes: after the tag's name, or over the unusable one that is there. */
function splice(source: string, { location }: SourceElement, id: string): { start: number; end: number; text: string } {
  const written = location.attrs?.[ELEMENT_ID_ATTRIBUTE];
  if (written) return { start: written.startOffset, end: written.endOffset, text: `${ELEMENT_ID_ATTRIBUTE}="${id}"` };
  const name = /^<[^\s/>]+/.exec(source.slice(location.startTag.startOffset, location.startTag.endOffset))![0];
  const at = location.startTag.startOffset + name.length;
  return { start: at, end: at, text: ` ${ELEMENT_ID_ATTRIBUTE}="${id}"` };
}

export function assignElementIds(source: string, { previous, createId = randomId }: AssignOptions = {}): AssignedIds {
  const elements = indexElements(source);
  const given = new Map<SourceElement, string>();
  const used = new Set<string>();
  const before = previous === undefined ? [] : indexElements(previous);
  // Of the elements that repeat an id, the one most like the element that had it keeps it; else the first.
  const had = new Map(before.map((element) => [element.id, element]));
  const likeness = (element: SourceElement): number => {
    const original = had.get(element.id);
    const at = original ? SIGNS.findIndex((sign) => sign(element) !== '' && sign(element) === sign(original)) : -1;
    return at === -1 ? SIGNS.length : at;
  };
  for (const element of [...elements].sort((a, b) => likeness(a) - likeness(b))) {
    if (element.id === undefined || used.has(element.id)) continue;
    given.set(element, element.id);
    used.add(element.id);
  }

  carryOver(elements, before, given);
  const known = new Set([...before.flatMap((element) => element.id ?? []), ...given.values()]);

  const edits: Array<ReturnType<typeof splice>> = [];
  for (const element of elements) {
    let id = given.get(element);
    if (id !== undefined && id === element.id) continue;
    if (id === undefined) {
      do id = createId();
      while (known.has(id));
      known.add(id);
      given.set(element, id);
    }
    edits.push(splice(source, element, id));
  }
  // Joined once: slicing the growing result for each edit is quadratic on a large screen.
  const pieces: string[] = [];
  let copied = 0;
  for (const { start, end, text } of edits) {
    pieces.push(source.slice(copied, start), text);
    copied = end;
  }
  const html = pieces.join('') + source.slice(copied);

  const present = new Set(given.values());
  return { html, lost: [...new Set(before.flatMap((element) => element.id ?? []))].filter((id) => !present.has(id)) };
}

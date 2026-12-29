/**
 * Reading and checking a deck's source (SDD-154 F5-19). Like any screen it is untrusted: it is parsed only
 * through {@link parseDesignHtml}, which bounds what hostile markup costs.
 */
import { DECK_MAX_SLIDES, DECK_NOTES_CLASS, DECK_SLIDE_CLASS, deckSlideIdSchema, type DeckSlide } from '@prdm/contracts';
import type { DefaultTreeAdapterTypes } from 'parse5';
import { parseDesignHtml } from './parse.js';

type Element = DefaultTreeAdapterTypes.Element;
type Node = DefaultTreeAdapterTypes.ChildNode;

export interface SourceSlide extends DeckSlide {
  /** Where its element is written: offsets into the source. */
  start: number;
  end: number;
}

export type DeckIssueCode = 'no_slides' | 'too_many_slides' | 'slide_without_id' | 'duplicate_slide_id' | 'misplaced_slide' | 'misplaced_notes';

const attribute = (element: Element, name: string): string => element.attrs.find((candidate) => candidate.name === name)?.value ?? '';
const hasClass = (element: Element, name: string): boolean => attribute(element, 'class').split(/\s+/).includes(name);
const isSlide = (element: Element): boolean => element.tagName === 'section' && hasClass(element, DECK_SLIDE_CLASS);
const isNotes = (element: Element): boolean => element.tagName === 'aside' && hasClass(element, DECK_NOTES_CLASS);

function textOf(node: Node): string {
  if ('value' in node) return node.value;
  return 'childNodes' in node ? node.childNodes.map(textOf).join('') : '';
}

const spaced = (text: string): string => text.replace(/\s+/g, ' ').trim();

interface Found {
  slides: Element[];
  /** The notes of each slide, by the slide. */
  notes: Map<Element, string[]>;
  titles: Map<Element, string>;
  misplaced: Set<DeckIssueCode>;
}

function find(source: string): Found {
  const found: Found = { slides: [], notes: new Map(), titles: new Map(), misplaced: new Set() };
  // Notes are read whole, once: read again at each level, nested ones would copy their text hundreds of times.
  const visit = (nodes: readonly Node[], parent: string, slide: Element | undefined, inNotes: boolean): void => {
    for (const node of nodes) {
      if (!('tagName' in node)) continue;
      let inside = slide;
      if (isSlide(node)) {
        if (parent !== 'body') found.misplaced.add('misplaced_slide');
        else {
          found.slides.push(node);
          inside = node;
        }
      } else if (isNotes(node) && !inNotes) {
        if (!slide) found.misplaced.add('misplaced_notes');
        else {
          const notes = found.notes.get(slide);
          if (notes) notes.push(spaced(textOf(node)));
          else found.notes.set(slide, [spaced(textOf(node))]);
        }
      } else if (slide && /^h[1-6]$/.test(node.tagName) && !found.titles.has(slide)) {
        found.titles.set(slide, spaced(textOf(node)));
      }
      visit(node.childNodes, node.tagName, inside, inNotes || isNotes(node));
    }
  };
  visit(parseDesignHtml(source, { sourceCodeLocationInfo: true }).childNodes, '', undefined, false);
  return found;
}

/** What a slide shows, without its notes, for one with no heading. */
function shownText(node: Node): string {
  if ('tagName' in node && isNotes(node)) return '';
  if ('value' in node) return node.value;
  return 'childNodes' in node ? node.childNodes.map(shownText).join('') : '';
}

export interface Splice {
  start: number;
  end: number;
  /** What goes in that stretch; nothing by default. */
  text?: string;
}

/** `source` with each stretch replaced, in one pass: a page rebuilt once per cut would block the server. */
export function spliced(source: string, edits: readonly Splice[]): string {
  const pieces: string[] = [];
  let at = 0;
  for (const { start, end, text = '' } of [...edits].sort((a, b) => a.start - b.start)) {
    pieces.push(source.slice(at, Math.max(at, start)), text);
    at = Math.max(at, end);
  }
  pieces.push(source.slice(at));
  return pieces.join('');
}

/**
 * The page without its speaker's notes: what a preview of a deck serves, so that no style of the design can put
 * them on screen or on the projector. The rest stays byte for byte.
 */
export function withoutNotes(source: string): string {
  const cuts: Splice[] = [];
  const visit = (nodes: readonly Node[]): void => {
    for (const node of nodes) {
      if (!('tagName' in node)) continue;
      const location = node.sourceCodeLocation;
      // Whole: what is nested in notes goes with them.
      if (isNotes(node) && location) cuts.push({ start: location.startOffset, end: location.endOffset });
      else visit(node.childNodes);
    }
  };
  visit(parseDesignHtml(source, { sourceCodeLocationInfo: true }).childNodes);
  return spliced(source, cuts);
}

/** The slides in the order they are written. */
export function readDeck(source: string): SourceSlide[] {
  const { slides, notes, titles } = find(source);
  return slides.map((element) => ({
    id: attribute(element, 'id'),
    title: (titles.get(element) || spaced(shownText(element))).slice(0, 200),
    notes: (notes.get(element) ?? []).join('\n'),
    start: element.sourceCodeLocation!.startOffset,
    end: element.sourceCodeLocation!.endOffset,
  }));
}

const MESSAGES: Readonly<Record<DeckIssueCode, string>> = {
  no_slides: `a deck needs at least one <section class="${DECK_SLIDE_CLASS}" id="…"> in <body>`,
  too_many_slides: `a deck has at most ${DECK_MAX_SLIDES} slides`,
  slide_without_id: 'every slide needs its own id, starting with a letter',
  duplicate_slide_id: 'two slides have the same id',
  misplaced_slide: 'every slide is a direct child of <body>',
  misplaced_notes: `<aside class="${DECK_NOTES_CLASS}"> goes inside its slide`,
};

export function checkDeck(source: string): { code: DeckIssueCode; message: string }[] {
  const { slides, misplaced } = find(source);
  const codes = new Set(misplaced);
  if (slides.length === 0) codes.add('no_slides');
  if (slides.length > DECK_MAX_SLIDES) codes.add('too_many_slides');
  const ids = slides.map((element) => attribute(element, 'id'));
  if (ids.some((id) => !deckSlideIdSchema.safeParse(id).success)) codes.add('slide_without_id');
  if (new Set(ids.filter(Boolean)).size !== ids.filter(Boolean).length) codes.add('duplicate_slide_id');
  return [...codes].map((code) => ({ code, message: MESSAGES[code] }));
}

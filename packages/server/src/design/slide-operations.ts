/**
 * Moving, duplicating and deleting the slides of a deck (SDD-154 F5-22). Each change is spliced over the
 * stretches of the source that write the slides, so everything else stays byte for byte, and the result is read
 * again: it has to hold the slides that were asked for, each as it was written, or nothing is applied.
 */
import { DECK_MAX_SLIDES, type DeckOperation, type DeckSlide } from '@prdm/contracts';
import type { DefaultTreeAdapterTypes } from 'parse5';
import { readDeck, spliced, type SourceSlide, type Splice as Cut } from './deck.js';
import { ELEMENT_ID_ATTRIBUTE } from './element-ids.js';
import { DesignTooComplexError, parseDesignHtml } from './parse.js';
import { refuse } from './patch-checks.js';

type Node = DefaultTreeAdapterTypes.ChildNode;

export interface DeckChange {
  source: string;
  /** The slide the operation was about, as it ended up: the copy, for a duplicate. */
  slide: DeckSlide & { number: number };
}

/** The indentation of `at`, when nothing else is before it on its line. */
function indentOf(source: string, at: number): string | null {
  const before = source.slice(source.lastIndexOf('\n', at - 1) + 1, at);
  return /^[ \t]*$/.test(before) ? before : null;
}

/** The slide as written, with `id` for its own and without the element ids: the store gives the copy new ones. */
function copyOf(source: string, slide: SourceSlide, id: string): string {
  const edits: Cut[] = [];
  const visit = (nodes: readonly Node[]): void => {
    for (const node of nodes) {
      if (!('tagName' in node)) continue;
      const location = node.sourceCodeLocation;
      if (location && location.startOffset >= slide.start && location.startOffset < slide.end) {
        const own = location.attrs?.[ELEMENT_ID_ATTRIBUTE];
        // With the space before it.
        if (own) edits.push({ start: own.startOffset - (/\s/.test(source[own.startOffset - 1]!) ? 1 : 0) - slide.start, end: own.endOffset - slide.start, text: '' });
        const named = location.startOffset === slide.start ? location.attrs?.id : undefined;
        if (named) edits.push({ start: named.startOffset - slide.start, end: named.endOffset - slide.start, text: `id="${id}"` });
      }
      visit(node.childNodes);
    }
  };
  visit(parseDesignHtml(source, { sourceCodeLocationInfo: true }).childNodes);
  return spliced(source.slice(slide.start, slide.end), edits);
}

function freeId(slides: readonly SourceSlide[], from: string): string {
  const taken = new Set(slides.map((slide) => slide.id));
  for (let n = 1; ; n += 1) {
    const id = `${from.slice(0, 50)}-copia${n === 1 ? '' : n}`;
    if (!taken.has(id)) return id;
  }
}

/** What each slide says, whatever its ids are. */
const written = (source: string, slide: SourceSlide): string => source.slice(slide.start, slide.end).replace(/\s(?:data-cn-id|id)=(?:"[^"]*"|'[^']*'|[^\s>]+)/g, '');

interface Plan {
  source: string;
  /** The slides the result must hold: the id of each, and the slide of the original it is written as. */
  expected: { id: string; as: SourceSlide }[];
  about: string;
}

function plan(source: string, slides: readonly SourceSlide[], at: number, operation: DeckOperation): Plan {
  const target = slides[at]!;
  const same = slides.map((slide) => ({ id: slide.id, as: slide }));
  if (operation.kind === 'move') {
    if (operation.to > slides.length) refuse('invalid_target', `the deck has ${slides.length} slides`);
    const order = same.filter((_, index) => index !== at);
    order.splice(operation.to - 1, 0, same[at]!);
    // The slides change places; what is between the places stays where it is.
    const edits = slides.map((slot, index) => ({ start: slot.start, end: slot.end, text: source.slice(order[index]!.as.start, order[index]!.as.end) }));
    return { source: spliced(source, edits), expected: order, about: target.id };
  }
  if (operation.kind === 'delete') {
    if (slides.length === 1) refuse('last_element', 'a deck keeps at least one slide');
    const indent = indentOf(source, target.start);
    const newline = /^[ \t]*\r?\n/.exec(source.slice(target.end));
    const whole = indent !== null && newline ? { start: target.start - indent.length, end: target.end + newline[0].length } : { start: target.start, end: target.end };
    return { source: spliced(source, [{ ...whole, text: '' }]), expected: same.filter((_, index) => index !== at), about: target.id };
  }
  if (slides.length >= DECK_MAX_SLIDES) refuse('invalid_target', `a deck has at most ${DECK_MAX_SLIDES} slides`);
  const id = freeId(slides, target.id);
  const indent = indentOf(source, target.start);
  const line = indent === null ? '' : `${source.includes('\r\n') ? '\r\n' : '\n'}${indent}`;
  return {
    source: spliced(source, [{ start: target.end, end: target.end, text: line + copyOf(source, target, id) }]),
    expected: [...same.slice(0, at + 1), { id, as: target }, ...same.slice(at + 1)],
    about: id,
  };
}

/** The deck with `operation` applied. Throws `SourcePatchError` and changes nothing when it cannot be done cleanly. */
export function applyDeckOperation(source: string, operation: DeckOperation): DeckChange {
  try {
    const slides = readDeck(source);
    const found = slides.find((slide) => slide.id === operation.slideId) ?? refuse('element_not_found', `no slide "${operation.slideId}"`);
    if (new Set(slides.map((slide) => slide.id)).size !== slides.length) refuse('ambiguous_id', 'two slides have the same id; fix that first');
    // The parser ends an unclosed slide past what closes the page: cutting there would take that too.
    if (slides.some(({ start, end }) => !/<\/section\s*>$/i.test(source.slice(start, end)))) refuse('unsafe_source', 'a slide is missing its </section>; close it first');
    const at = slides.indexOf(found);
    const result = plan(source, slides, at, operation);
    const read = readDeck(result.source);
    const asked = read.length === result.expected.length && result.expected.every(({ id, as }, index) => read[index]!.id === id && written(result.source, read[index]!) === written(source, as));
    if (!asked) refuse('unsafe_source', 'that change would not be read as asked; edit the source instead');
    const number = read.findIndex((slide) => slide.id === result.about);
    // A deleted slide is told as it was.
    const { id, title, notes } = read[number] ?? found;
    return { source: result.source, slide: { id, title, notes, number: (number === -1 ? at : number) + 1 } };
  } catch (error: unknown) {
    if (error instanceof DesignTooComplexError) return refuse('too_complex', error.message);
    throw error;
  }
}

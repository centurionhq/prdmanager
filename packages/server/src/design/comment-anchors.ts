/**
 * Where a comment's anchor stands against the screen as it is now (SDD-142, WO-958; PRD-046 R11.3). A
 * comment keeps what its element looked like when it was made; the state is worked out from that and the
 * current source, so it holds after a patch, a regeneration, an undo or a restore alike.
 */
import { createHash } from 'node:crypto';
import type { DesignAnchorState, DesignCommentAnchor } from '@prdm/contracts';
import { serialize, type DefaultTreeAdapterTypes } from 'parse5';
import { readDeck, type SourceSlide } from './deck.js';
import { ELEMENT_ID_ATTRIBUTE, indexElements } from './element-ids.js';
import { DesignTooComplexError } from './parse.js';

type Element = DefaultTreeAdapterTypes.Element;

export type AnchorSnapshot =
  /** The element commented on: what it says and where it is. */
  | { tag: string; content: string; position: string }
  /** A point or area of a slide: what the slide says and its place in the deck (SDD-154 F5-22). */
  | { slide: string; number: number }
  /** A point or area of no element: the whole screen. */
  | { file: string };

const digest = (value: string): string => createHash('sha256').update(value).digest('hex').slice(0, 32);

/** What an element says, however its source is spaced and whatever ids are inside it. */
function contentOf(element: Element): string {
  const attrs = element.attrs
    .filter(({ name }) => name !== ELEMENT_ID_ATTRIBUTE)
    .map(({ name, value }) => `${name}=${value}`)
    .sort();
  const inner = serialize(element).replace(new RegExp(` ${ELEMENT_ID_ATTRIBUTE}="[^"]*"`, 'g'), '');
  return digest(JSON.stringify([attrs, inner.replace(/\s+/g, ' ').replace(/ ?([<>]) ?/g, '$1').trim()]));
}

/** Its place among the elements around it, from the root. */
function positionOf(element: Element): string {
  const steps: number[] = [];
  for (let node = element; node.parentNode && 'childNodes' in node.parentNode; node = node.parentNode as Element) {
    steps.unshift(node.parentNode.childNodes.filter((child) => 'tagName' in child).indexOf(node));
  }
  return steps.join('.');
}

type Found = { tag: string; element: Element };

function elementsById(source: string): Map<string, Found> {
  const byId = new Map<string, Found>();
  try {
    for (const { id, tag, element } of indexElements(source)) if (id !== undefined && !byId.has(id)) byId.set(id, { tag, element });
  } catch (error: unknown) {
    if (!(error instanceof DesignTooComplexError)) throw error;
  }
  return byId;
}

/** What each slide says, whatever its element ids, and its place. */
function slidesById(source: string): Map<string, { slide: string; number: number }> {
  let slides: SourceSlide[] = [];
  try {
    slides = readDeck(source);
  } catch (error: unknown) {
    if (!(error instanceof DesignTooComplexError)) throw error;
  }
  const ids = new RegExp(` ${ELEMENT_ID_ATTRIBUTE}="[^"]*"`, 'g');
  return new Map(slides.map(({ id, start, end }, index) => [id, { slide: digest(source.slice(start, end).replace(ids, '').replace(/\s+/g, ' ')), number: index + 1 }]));
}

export interface AnchorReader {
  /** `null` when the anchor names an element the screen does not have. */
  snapshot(anchor: DesignCommentAnchor): AnchorSnapshot | null;
  state(anchor: DesignCommentAnchor, snapshot: AnchorSnapshot): DesignAnchorState;
}

/** Everything about one screen, read once however many comments it has; `null` for a screen that is gone. */
export function createAnchorReader(source: string | null): AnchorReader {
  let byId: Map<string, Found> | undefined;
  let file: string | undefined;
  const taken = new Map<string, AnchorSnapshot | null>();

  let slides: Map<string, { slide: string; number: number }> | undefined;
  const snapshot = (anchor: DesignCommentAnchor): AnchorSnapshot | null => {
    const { elementId } = anchor;
    if (source === null) return null;
    if (elementId === undefined && 'slideId' in anchor && anchor.slideId !== undefined) return (slides ??= slidesById(source)).get(anchor.slideId) ?? null;
    if (elementId === undefined) return { file: (file ??= digest(source)) };
    let found = taken.get(elementId);
    if (found === undefined) {
      const element = (byId ??= elementsById(source)).get(elementId);
      found = element ? { tag: element.tag, content: contentOf(element.element), position: positionOf(element.element) } : null;
      taken.set(elementId, found);
    }
    return found;
  };

  return {
    snapshot,
    state(anchor, before) {
      const now = snapshot(anchor);
      if (!now) return 'lost';
      if ('file' in now) return 'file' in before && now.file === before.file ? 'current' : 'outdated';
      if ('slide' in now) {
        if (!('slide' in before) || now.slide !== before.slide) return 'outdated';
        return now.number === before.number ? 'current' : 'moved';
      }
      if ('file' in before || 'slide' in before || now.tag !== before.tag || now.content !== before.content) return 'outdated';
      return now.position === before.position ? 'current' : 'moved';
    },
  };
}

export const takeAnchorSnapshot = (source: string, anchor: DesignCommentAnchor): AnchorSnapshot | null => createAnchorReader(source).snapshot(anchor);

/** `source` is `null` when the screen no longer exists. */
export const anchorState = (anchor: DesignCommentAnchor, snapshot: AnchorSnapshot, source: string | null): DesignAnchorState => createAnchorReader(source).state(anchor, snapshot);

/**
 * Turning a block of text into another: paragraph, title or list (SDD-163, WO-1170). The content goes over as
 * it is written; a list takes a line of the block per item and gives them back the same way.
 */
import { defaultTreeAdapter, html as parse5Html, type DefaultTreeAdapterTypes } from 'parse5';
import type { DesignBlock } from '@prdm/contracts';
import { ELEMENT_ID_ATTRIBUTE, type SourceElement } from './element-ids.js';
import { refuse } from './patch-checks.js';

type Element = DefaultTreeAdapterTypes.Element;
type ChildNode = DefaultTreeAdapterTypes.ChildNode;

const BLOCKS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol']);
/** What a line of text may hold and still be one. */
const INLINE = new Set(['a', 'span', 'b', 'strong', 'i', 'em', 'u', 's', 'br', 'small', 'mark', 'code', 'sub', 'sup', 'img', 'abbr', 'time', 'del', 'ins', 'q', 'cite', 'kbd']);

const isList = (tag: string): boolean => tag === 'ul' || tag === 'ol';
const isBlank = (node: ChildNode): boolean => 'value' in node && node.value.trim() === '';

const inline = (node: ChildNode): boolean => node.nodeName === '#text' || ('tagName' in node && INLINE.has(node.tagName) && node.childNodes.every(inline));

/** The items of a list that can be joined into one block without losing anything. */
function itemsOf(list: Element): Element[] {
  const items = list.childNodes.filter((child) => !isBlank(child));
  const plain = (item: ChildNode): item is Element =>
    'tagName' in item && item.tagName === 'li' && item.attrs.every((attribute) => attribute.name === ELEMENT_ID_ATTRIBUTE) && item.childNodes.every(inline);
  if (!items.every(plain)) refuse('nested_markup', 'the list holds more than lines of text (a class, another list or other structure), which a block would lose');
  return items as Element[];
}

export interface BlockContent {
  /** The new content, as source. */
  content: string;
  /** The same, as the tree has to read it. */
  children: ChildNode[];
}

/** The stretch of the source between an element's tags. */
export type ContentOf = (element: Element) => string;

const newElement = (tag: string, children: ChildNode[]): Element => {
  const element = defaultTreeAdapter.createElement(tag, parse5Html.NS.HTML, []);
  element.childNodes = children;
  return element;
};

function toList(element: Element, source: string, start: number, end: number): BlockContent {
  if (!element.childNodes.every(inline)) refuse('nested_markup', 'only lines of text can become a list');
  const breaks = element.childNodes.filter((child): child is Element => 'tagName' in child && child.tagName === 'br');
  const edges = [start, ...breaks.flatMap((node) => [node.sourceCodeLocation!.startOffset, node.sourceCodeLocation!.endOffset]), end];
  const lines = Array.from({ length: breaks.length + 1 }, (_, at) => source.slice(edges[2 * at], edges[2 * at + 1]));
  const items: ChildNode[][] = [[]];
  for (const child of element.childNodes) {
    if ('tagName' in child && child.tagName === 'br') items.push([]);
    else items.at(-1)!.push(child);
  }
  return { content: lines.map((line) => `<li>${line}</li>`).join(''), children: items.map((children) => newElement('li', children)) };
}

function fromList(element: Element, contentOf: ContentOf): BlockContent {
  const items = itemsOf(element);
  const children = items.flatMap((item, at) => (at === 0 ? item.childNodes : [newElement('br', []), ...item.childNodes]));
  return { content: items.map((item) => contentOf(item).trim()).join('<br>'), children };
}

/** What the new block holds. Between blocks of the same kind, nothing of it changes. */
export function blockContent(target: SourceElement, block: DesignBlock, source: string, range: { start: number; end: number }, contentOf: ContentOf): BlockContent {
  const { element, tag } = target;
  if (!BLOCKS.has(tag)) refuse('wrong_element', `<${tag}> is not a paragraph, a title or a list`);
  if (isList(tag) === isList(block)) return { content: source.slice(range.start, range.end), children: element.childNodes };
  return isList(block) ? toList(element, source, range.start, range.end) : fromList(element, contentOf);
}


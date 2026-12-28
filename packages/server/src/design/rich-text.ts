/**
 * The text of an element with format inside it (SDD-163, WO-1169): bold, italic, underline, color and links.
 * The app gives stretches of text and what they are; the markup is written here, escaped. An element is only
 * written again when all it holds is that same format, so that nothing else is lost.
 */
import type { DefaultTreeAdapterTypes } from 'parse5';
import type { DesignTextRun } from '@prdm/contracts';
import { ELEMENT_ID_ATTRIBUTE } from './element-ids.js';
import { assertStyleValue, assertUrl, declarations, refuse, SourcePatchError } from './patch-checks.js';

type Element = DefaultTreeAdapterTypes.Element;
type ChildNode = DefaultTreeAdapterTypes.ChildNode;

/** Where a person writes text. */
const TEXT_HOLDERS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'a', 'span', 'div', 'button', 'label', 'td', 'th', 'blockquote', 'figcaption', 'small', 'strong', 'em', 'b', 'i', 'u']);
const PLAIN_FORMAT = new Set(['b', 'strong', 'i', 'em', 'u', 'br']);

export const escapeText = (value: string): string => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
export const escapeAttribute = (value: string): string => escapeText(value).replaceAll('"', '&quot;');

const isLinkInside = (href: string): boolean => {
  try {
    assertUrl(href, { image: false });
    return true;
  } catch (error: unknown) {
    if (error instanceof SourcePatchError) return false;
    throw error;
  }
};

/** Whether writing the text again would keep everything this node says. */
export function isInlineFormat(node: ChildNode): boolean {
  if (node.nodeName === '#text') return true;
  if (!('tagName' in node)) return false;
  const attrs = node.attrs.filter((attribute) => attribute.name !== ELEMENT_ID_ATTRIBUTE);
  if (!node.childNodes.every(isInlineFormat)) return false;
  if (PLAIN_FORMAT.has(node.tagName)) return attrs.length === 0;
  if (attrs.length !== 1) return false;
  const [{ name, value }] = attrs as [Element['attrs'][number]];
  if (node.tagName === 'a') return name === 'href' && isLinkInside(value);
  return node.tagName === 'span' && name === 'style' && /^color\s*:[^;]*;?$/i.test(value.trim()) && declarations(value).length === 1;
}

/** One stretch, without its link. A `\n` is a line break. */
function writeRun({ text, bold, italic, underline, color }: DesignTextRun): string {
  if (color !== undefined) assertStyleValue(color);
  let written = text.replace(/\r\n?/g, '\n').split('\n').map(escapeText).join('<br>');
  if (underline) written = `<u>${written}</u>`;
  if (italic) written = `<i>${written}</i>`;
  if (bold) written = `<b>${written}</b>`;
  return color === undefined ? written : `<span style="color: ${escapeAttribute(color)}">${written}</span>`;
}

/** The markup of the stretches; those that follow each other to one destination share one link. */
function writeRuns(runs: readonly DesignTextRun[]): string {
  let written = '';
  for (let at = 0; at < runs.length; ) {
    const { href } = runs[at]!;
    let inside = '';
    do inside += writeRun(runs[at++]!);
    while (at < runs.length && runs[at]!.href === href);
    if (href === undefined) written += inside;
    else {
      assertUrl(href, { image: false });
      written += `<a href="${escapeAttribute(href)}">${inside}</a>`;
    }
  }
  return written;
}

/** The new content of the element, once it is known that what it has can be written again. */
export function richContent(element: Element, runs: readonly DesignTextRun[]): string {
  if (element.namespaceURI !== 'http://www.w3.org/1999/xhtml' || !TEXT_HOLDERS.has(element.tagName)) refuse('wrong_element', `<${element.tagName}> holds no text to format`);
  if (!element.childNodes.every(isInlineFormat)) {
    refuse('nested_markup', 'it holds more than inline format (a class, an image or other structure): format the whole element instead, so that nothing is lost');
  }
  if (runs.some((run) => run.href !== undefined)) {
    for (let node: Element | undefined = element; node && 'tagName' in node; node = node.parentNode as Element | undefined) {
      if (node.tagName === 'a' || node.tagName === 'button') refuse('invalid_value', `a link cannot go inside a <${node.tagName}>`);
    }
  }
  return writeRuns(runs);
}

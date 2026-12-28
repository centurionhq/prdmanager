/**
 * The element that takes another one's place (SDD-161, WO-1144). Its HTML is written by the model, so it is
 * parsed first and only what is checked here is written out again, by the serializer: nothing of the text as
 * it came reaches the design.
 */
import { randomBytes } from 'node:crypto';
import { parseFragment, type DefaultTreeAdapterTypes } from 'parse5';
import { ELEMENT_ID_ATTRIBUTE, type SourceElement } from './element-ids.js';
import { parseDesignHtml } from './parse.js';
import { assertStyleValue, assertText, assertUrl, declarations, refuse } from './patch-checks.js';
import { HTML_ELEMENTS, SVG_ELEMENTS } from './sanitize.js';

type Element = DefaultTreeAdapterTypes.Element;
type Attribute = Element['attrs'][number];

const HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
/** What speaks for the whole screen, not for one element of it. */
const WHOLE_SCREEN = new Set(['html', 'head', 'body', 'title', 'style']);
/** Run code, send or fetch something, or are Centurion's own. */
const FORBIDDEN_ATTRIBUTE = /^(on|data-cn-href$)|^(srcset|srcdoc|action|formaction|nonce|http-equiv|is|ping|poster|background|data|xml:base)$/;
const OUTSIDE_PAINT = /url\s*\((?!\s*["']?#)|\\[0-9a-f]/i;
/** The elements that carry no id (see `element-ids.ts`). */
const UNMARKED = new Set(['br', 'wbr']);

function assertElement({ tagName, namespaceURI }: Element): void {
  const known = namespaceURI === HTML_NAMESPACE ? HTML_ELEMENTS.has(tagName) && !WHOLE_SCREEN.has(tagName) : namespaceURI === SVG_NAMESPACE && SVG_ELEMENTS.has(tagName);
  if (!known) refuse('invalid_replacement', `<${tagName}> cannot be put in a design`);
}

function assertAttribute(element: Element, { name, value, prefix }: Attribute): void {
  const full = `${prefix ? `${prefix}:` : ''}${name}`.toLowerCase();
  if (FORBIDDEN_ATTRIBUTE.test(full)) refuse('invalid_attribute', `"${full}" cannot be set`);
  assertText(value);
  // The namespace declarations of a drawing name a namespace; nothing is loaded from them.
  if (prefix === 'xmlns' || full === 'xmlns') return;
  const svg = element.namespaceURI === SVG_NAMESPACE;
  if (name === 'href') {
    if (svg ? !value.startsWith('#') : element.tagName !== 'a') refuse('invalid_value', 'it can only point inside the design');
    if (!value.startsWith('#')) assertUrl(value, { image: false });
  } else if (name === 'src') {
    if (svg || element.tagName !== 'img') refuse('invalid_attribute', 'only an image has a source');
    assertUrl(value, { image: true });
  } else if (name === 'style') {
    for (const declaration of declarations(value)) assertStyleValue(declaration.slice(declaration.indexOf(':') + 1));
    if (/@|expression\s*\(/i.test(value)) refuse('invalid_value', 'not a list of CSS declarations');
  } else if (svg && OUTSIDE_PAINT.test(value)) {
    refuse('invalid_value', 'it can only point inside this screen');
  }
}

/** The one element `html` writes, as it reads where the target is. */
function onlyElement(html: string, parent: Element): Element {
  // Refuses the shapes that are expensive to parse before the fragment is parsed.
  parseDesignHtml(html);
  const written = parseFragment(parent, html, {}).childNodes.filter((node) => !('value' in node) || node.value.trim() !== '');
  const [root] = written;
  if (written.length !== 1 || !root || !('tagName' in root)) return refuse('invalid_replacement', 'it has to be exactly one element');
  // A whole document, or a `<body>`, loses its tags in a fragment: what remains is not what was asked.
  if (/<\/?(html|head|body)[\s/>]/i.test(html)) refuse('invalid_replacement', 'it has to be exactly one element');
  return root;
}

const idOf = (element: Element): string | undefined => element.attrs.find((attribute) => attribute.name === ELEMENT_ID_ATTRIBUTE)?.value;

function idsUnder(element: Element): string[] {
  return element.childNodes.flatMap((child) => ('tagName' in child ? [idOf(child), ...idsUnder(child)].filter((id): id is string => id !== undefined) : []));
}

const setId = (element: Element, id: string | undefined): void => {
  const others = element.attrs.filter((attribute) => attribute.name !== ELEMENT_ID_ATTRIBUTE);
  element.attrs = id === undefined ? others : [{ name: ELEMENT_ID_ATTRIBUTE, value: id }, ...others];
};

/**
 * Checks every element and gives it its id: the root the target's, a child the one it already had inside the
 * target, and a new one otherwise, so that no id is taken from elsewhere in the screen.
 */
function prepare(element: Element, keepable: Set<string>, drawing: boolean): void {
  for (const child of element.childNodes) {
    if (child.nodeName === '#comment') refuse('invalid_replacement', 'no comments');
    if (!('tagName' in child)) continue;
    assertElement(child);
    for (const attribute of child.attrs) assertAttribute(child, attribute);
    const had = idOf(child);
    const marked = !drawing && !UNMARKED.has(child.tagName);
    const kept = had !== undefined && keepable.delete(had) ? had : undefined;
    setId(child, kept ?? (marked ? `cn-${randomBytes(6).toString('hex')}` : undefined));
    prepare(child, keepable, drawing || child.tagName === 'svg');
  }
}

export function replacementFor(html: string, target: SourceElement): Element {
  const element = onlyElement(html, target.element.parentNode as Element);
  assertElement(element);
  for (const attribute of element.attrs) assertAttribute(element, attribute);
  const id = idOf(element);
  if (id !== undefined && id !== target.id) refuse('invalid_replacement', `the element keeps its own id, "${target.id}"`);
  setId(element, target.id);
  const keepable = new Set(idsUnder(target.element));
  keepable.delete(target.id!);
  prepare(element, keepable, element.tagName === 'svg');
  return element;
}

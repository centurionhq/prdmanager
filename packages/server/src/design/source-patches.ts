/**
 * The changes a person makes to a design by hand, applied to its source (SDD-142, WO-948).
 *
 * The operations come from nexu-io/open-design, `apps/web/src/edit-mode/source-patches.ts` at commit
 * 43b970b4769fb848cb8e551e2b03a8d587cf3cfb (Apache-2.0; license kept in `packages/design-content/LICENSE`).
 * Rewritten: the origin parses the document and writes all of it back, here each change is spliced over the
 * part of the source it is about, and then checked by parsing the result: it has to mean exactly the change
 * that was asked, or nothing is applied.
 *
 * What comes out is still a source like any other: it is sanitized before it is shown.
 */
import { serialize, type DefaultTreeAdapterTypes } from 'parse5';
import type { DesignPatchOperation } from '@prdm/contracts';
import { indexElements, type SourceElement } from './element-ids.js';
import { DesignTooComplexError, parseDesignHtml } from './parse.js';

export type SourcePatchErrorCode =
  | 'element_not_found'
  | 'ambiguous_id'
  | 'wrong_element'
  | 'nested_markup'
  | 'invalid_value'
  | 'invalid_attribute'
  | 'root_element'
  | 'last_element'
  | 'invalid_target'
  | 'unsafe_source'
  | 'too_complex';

export class SourcePatchError extends Error {
  constructor(
    public readonly code: SourcePatchErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'SourcePatchError';
  }
}

type Element = DefaultTreeAdapterTypes.Element;
type ChildNode = DefaultTreeAdapterTypes.ChildNode;
type TextNode = DefaultTreeAdapterTypes.TextNode;
type Attribute = Element['attrs'][number];
type Of<Kind extends DesignPatchOperation['kind']> = Extract<DesignPatchOperation, { kind: Kind }>;

/** A replacement of `source.slice(start, end)`. */
interface Edit {
  start: number;
  end: number;
  text: string;
}

const HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const NOT_TEXT = new Set(['script', 'style', 'template']);
/** These are set by their own operations, run code, fetch, or are Centurion's own. */
const FORBIDDEN_ATTRIBUTE = /^(on|data-cn-|xmlns)|^(href|src|srcset|srcdoc|style|action|formaction|nonce|http-equiv|is|ping|poster|background|data)$/;
const ATTRIBUTE_NAME = /^[A-Za-z][A-Za-z0-9-]*$/;
const PROPERTY_NAME = /^(--[A-Za-z0-9_-]+|-?[a-z][a-z-]*)$/;
const IMAGE_DATA = /^data:image\/(png|jpeg|gif|webp|avif|svg\+xml)[;,]/i;

const refuse = (code: SourcePatchErrorCode, message: string): never => {
  throw new SourcePatchError(code, message);
};

const escapeText = (value: string): string => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const escapeAttribute = (value: string): string => escapeText(value).replaceAll('"', '&quot;');

function assertText(value: string): void {
  if (value.includes('\0') || /\p{Surrogate}/u.test(value)) refuse('invalid_value', 'the text must be well-formed and without NUL characters');
}

/** A place inside the design: a fragment, or a relative path. Images may also carry their own data. */
function assertUrl(url: string, { image }: { image: boolean }): void {
  const inside = url !== '' && !/[\u0000- \\]/.test(url) && !url.startsWith('/') && !url.includes(':');
  if (!inside && !(image && IMAGE_DATA.test(url) && !/[\u0000-\u001f]/.test(url))) refuse('invalid_value', 'it can only point inside the design');
}

/** A value that stays one declaration: nothing that ends it, opens another, or fetches. */
function assertStyleValue(value: string): void {
  let depth = 0;
  let quote = '';
  for (const character of value) {
    if (quote) {
      if (character === quote) quote = '';
    } else if (character === '"' || character === "'") quote = character;
    else if (character === '(') depth += 1;
    else if (character === ')') depth -= 1;
    if (depth < 0) break;
  }
  if (quote || depth !== 0 || /[;{}<>\\@\u0000-\u001f]|\/\*|(url|expression|image|image-set|src)\s*\(/i.test(value)) {
    refuse('invalid_value', 'not a single CSS value');
  }
}

function declarations(style: string): string[] {
  const found: string[] = [];
  let current = '';
  let depth = 0;
  let quote = '';
  for (const character of style) {
    if (quote) {
      if (character === quote) quote = '';
    } else if (character === '"' || character === "'") quote = character;
    else if (character === '(') depth += 1;
    else if (character === ')') depth -= 1;
    else if (character === ';' && depth <= 0) {
      found.push(current);
      current = '';
      continue;
    }
    current += character;
  }
  // Whatever is added after an open string, function or comment would be swallowed by it.
  if (quote || depth !== 0 || /\/\*(?![\s\S]*\*\/)/.test(style)) refuse('unsafe_source', 'the style it has is left open; edit the source instead');
  return [...found, current].map((declaration) => declaration.trim()).filter(Boolean);
}

const propertyOf = (declaration: string): string => {
  const name = declaration.split(':', 1)[0]!.trim();
  return name.startsWith('--') ? name : name.toLowerCase();
};

function restyle(style: string, changes: Record<string, string>): string {
  let result = declarations(style);
  for (const [name, value] of Object.entries(changes)) {
    if (!PROPERTY_NAME.test(name)) refuse('invalid_value', `"${name}" is not a CSS property`);
    assertStyleValue(value);
    const at = result.findIndex((declaration) => propertyOf(declaration) === name);
    const others = result.filter((declaration) => propertyOf(declaration) !== name);
    if (value.trim() !== '') others.splice(at === -1 ? others.length : at, 0, `${name}: ${value.trim()}`);
    result = others;
  }
  return result.join('; ');
}

/** The attributes with `name` set to `value`, or without it. */
function withAttribute(attrs: readonly Attribute[], name: string, value: string | null): Attribute[] {
  const at = attrs.findIndex((attribute) => !attribute.prefix && attribute.name.toLowerCase() === name.toLowerCase());
  if (value === null) return attrs.filter((_, index) => index !== at);
  if (at === -1) return [...attrs, { name, value }];
  return attrs.map((attribute, index) => (index === at ? { ...attribute, value } : attribute));
}

/** Only the start tag is written again: from the attributes the parser read, so no repeated one comes back. */
function startTag(source: string, { element, location }: SourceElement, attrs: Attribute[]): Edit {
  const { startOffset: start, endOffset: end } = location.startTag;
  const written = source.slice(start, end);
  const name = /^<[^\s/>]+/.exec(written)![0];
  const rest = attrs.map((attribute) => ` ${attribute.prefix ? `${attribute.prefix}:` : ''}${attribute.name}="${escapeAttribute(attribute.value)}"`).join('');
  element.attrs = attrs;
  return { start, end, text: `${name}${rest}${written.endsWith('/>') ? ' />' : '>'}` };
}

function textNodes(element: Element): TextNode[] {
  return element.childNodes.flatMap((child): TextNode[] => {
    if ('value' in child) return child.value.trim() === '' ? [] : [child];
    return 'tagName' in child && !NOT_TEXT.has(child.tagName) ? textNodes(child) : [];
  });
}

/** The parser drops a newline written right after `<pre>` or `<textarea>`: one more keeps the one asked for. */
function opening({ tag, location }: SourceElement, at: number, content: string): string {
  return (tag === 'pre' || tag === 'textarea') && at === location.startTag.endOffset && /^[\r\n]/.test(content) ? '\n' : '';
}

/** Replaces the one piece of text the element shows, keeping the space around it. */
function writeText(source: string, target: SourceElement, value: string): Edit {
  const { element, location } = target;
  assertText(value);
  if (NOT_TEXT.has(target.tag) || VOID.has(target.tag) || element.namespaceURI !== HTML_NAMESPACE) refuse('wrong_element', `<${target.tag}> holds no text`);
  const nodes = textNodes(element);
  const hasElements = element.childNodes.some((child) => 'tagName' in child);
  if (nodes.length > 1 || (nodes.length === 0 && hasElements)) refuse('nested_markup', 'the text is spread over nested elements; edit them one by one');
  const node = nodes[0] ?? (element.childNodes.find((child) => 'value' in child) as TextNode | undefined);
  if (!node) {
    element.childNodes = [{ nodeName: '#text', value, parentNode: element }];
    const at = location.startTag.endOffset;
    return { start: at, end: at, text: opening(target, at, value) + escapeText(value) };
  }
  const { startOffset: start, endOffset: end } = node.sourceCodeLocation!;
  const written = source.slice(start, end);
  const before = nodes.length > 0 ? /^\s*/.exec(written)![0] : '';
  const after = nodes.length > 0 ? /\s*$/.exec(written)![0] : '';
  node.value = before + value + after;
  return { start, end, text: opening(target, start, before + value) + before + escapeText(value) + after };
}

/** Where the element's source ends, whether or not it was closed there. */
function endOf(node: ChildNode): number {
  const location = node.sourceCodeLocation;
  if (!('tagName' in node)) return location?.endOffset ?? 0;
  const element = node as Element;
  const own = element.sourceCodeLocation;
  if (own?.endTag) return own.endTag.endOffset;
  const open = own?.startTag?.endOffset ?? 0;
  if (VOID.has(element.tagName)) return open;
  return element.childNodes.reduce((end, child) => Math.max(end, endOf(child)), open);
}

/** The element as a stretch of the source, and the end tag it is missing. */
function extent(source: string, { element, location, tag }: SourceElement): { start: number; end: number; closing: string } {
  const start = location.startTag.startOffset;
  const end = start + source.slice(start, endOf(element)).trimEnd().length;
  const selfClosed = element.namespaceURI !== HTML_NAMESPACE && source.slice(start, location.startTag.endOffset).endsWith('/>');
  const open = !element.sourceCodeLocation?.endTag && !VOID.has(tag) && !selfClosed;
  return { start, end, closing: open ? `</${/^<([^\s/>]+)/.exec(source.slice(start))![1]}>` : '' };
}

/** The indentation of `at`, when nothing else is before it on its line. */
function indentOf(source: string, at: number): string | null {
  const before = source.slice(source.lastIndexOf('\n', at - 1) + 1, at);
  return /^[ \t]*$/.test(before) ? before : null;
}

/** Takes the stretch away, with its whole line if it had it to itself. */
function cut(source: string, start: number, end: number): Edit {
  const indent = indentOf(source, start);
  const newline = /^[ \t]*\r?\n/.exec(source.slice(end));
  return indent !== null && newline ? { start: start - indent.length, end: end + newline[0].length, text: '' } : { start, end, text: '' };
}

const detach = (element: Element): void => {
  const parent = element.parentNode as Element;
  parent.childNodes = parent.childNodes.filter((child) => child !== element);
};

function movable(target: SourceElement): void {
  if (target.tag === 'body') refuse('root_element', 'the body stays where it is');
}

function remove(source: string, target: SourceElement): Edit {
  movable(target);
  const parent = target.element.parentNode as Element;
  if (parent.tagName === 'body' && parent.childNodes.filter((child) => 'tagName' in child).length === 1) refuse('last_element', 'the screen would be left empty');
  const { start, end } = extent(source, target);
  detach(target.element);
  return cut(source, start, end);
}

function move(source: string, target: SourceElement, anchor: SourceElement, position: Of<'move'>['position']): Edit[] {
  movable(target);
  for (let node: unknown = anchor.element; node; node = (node as Element).parentNode) {
    if (node === target.element) refuse('invalid_target', 'an element cannot go inside itself');
  }
  if (position === 'inside' ? VOID.has(anchor.tag) : anchor.tag === 'body') refuse('invalid_target', 'nothing can be put there');

  const moved = extent(source, target);
  const chunk = source.slice(moved.start, moved.end) + moved.closing;
  const to = extent(source, anchor);
  const indent = indentOf(source, to.start);
  const line = indent === null ? '' : `${source.includes('\r\n') ? '\r\n' : '\n'}${indent}`;

  detach(target.element);
  const parent = position === 'inside' ? anchor.element : (anchor.element.parentNode as Element);
  const siblings = parent.childNodes.filter((child) => child !== target.element);
  const at = position === 'inside' ? siblings.length : siblings.indexOf(anchor.element) + (position === 'after' ? 1 : 0);
  parent.childNodes = [...siblings.slice(0, at), target.element, ...siblings.slice(at)];
  target.element.parentNode = parent;

  let insert: Edit;
  if (position === 'before') insert = { start: to.start, end: to.start, text: chunk + line };
  else if (position === 'after') insert = { start: to.end, end: to.end, text: to.closing + line + chunk };
  else {
    const endTag = anchor.element.sourceCodeLocation?.endTag;
    const inner = endTag?.startOffset ?? to.end;
    insert = { start: inner, end: inner, text: chunk + (endTag ? '' : to.closing) };
  }
  return [cut(source, moved.start, moved.end), insert];
}

/** The edits for one operation; the parsed tree is changed the same way, to check the result against. */
function plan(source: string, target: SourceElement, find: (id: string) => SourceElement, patch: DesignPatchOperation): Edit[] {
  switch (patch.kind) {
    case 'set-text':
      return [writeText(source, target, patch.value)];
    case 'set-link': {
      if (target.tag !== 'a') refuse('wrong_element', 'only a link has somewhere to go');
      assertUrl(patch.href, { image: false });
      const tag = startTag(source, target, withAttribute(target.element.attrs, 'href', patch.href));
      return patch.text === undefined || patch.text === textNodes(target.element)[0]?.value.trim() ? [tag] : [tag, writeText(source, target, patch.text)];
    }
    case 'set-image': {
      if (target.tag !== 'img') refuse('wrong_element', 'only an image has a source');
      assertUrl(patch.src, { image: true });
      assertText(patch.alt);
      return [startTag(source, target, withAttribute(withAttribute(target.element.attrs, 'src', patch.src), 'alt', patch.alt))];
    }
    case 'set-style': {
      const style = restyle(target.element.attrs.find((attribute) => attribute.name === 'style')?.value ?? '', patch.styles);
      return [startTag(source, target, withAttribute(target.element.attrs, 'style', style || null))];
    }
    case 'set-attributes': {
      let attrs = target.element.attrs;
      for (const [name, value] of Object.entries(patch.attributes)) {
        if (!ATTRIBUTE_NAME.test(name) || FORBIDDEN_ATTRIBUTE.test(name.toLowerCase())) refuse('invalid_attribute', `"${name}" cannot be set here`);
        if (value !== null) assertText(value);
        // Paint and filters take `url()` too, in drawings and in `style`; escapes could spell it.
        if (value !== null && /url\s*\((?!\s*["']?#)|\\[0-9a-f]/i.test(value)) refuse('invalid_value', 'it can only point inside this screen');
        attrs = withAttribute(attrs, name, value);
      }
      return [startTag(source, target, attrs)];
    }
    case 'remove':
      return [remove(source, target)];
    case 'move':
      if (patch.targetId === patch.id) refuse('invalid_target', 'an element cannot go next to itself');
      return move(source, target, find(patch.targetId), patch.position);
    case 'replace-element':
      return refuse('wrong_element', 'an element cannot be replaced yet');
  }
}

/** What a tree says, leaving out how the space between things is written. */
const meaning = (document: DefaultTreeAdapterTypes.Document): string => serialize(document).replace(/\s+/g, ' ').replace(/ ?([<>]) ?/g, '$1');

function documentOf(element: Element): DefaultTreeAdapterTypes.Document {
  let node: unknown = element;
  while ((node as Element).parentNode) node = (node as Element).parentNode;
  return node as DefaultTreeAdapterTypes.Document;
}

/** The source with `patch` applied. Throws `SourcePatchError` and changes nothing when it cannot be done cleanly. */
export function applySourcePatch(source: string, patch: DesignPatchOperation): string {
  try {
    const elements = indexElements(source);
    const find = (id: string): SourceElement => {
      const found = elements.filter((element) => element.id === id);
      if (found.length > 1) refuse('ambiguous_id', `more than one element is "${id}"`);
      return found[0] ?? refuse('element_not_found', `no element "${id}"`);
    };
    const target = find(patch.id);
    const expected = documentOf(target.element);
    const edits = plan(source, target, find, patch);
    // From the end; where two start at the same place, what is taken away goes before what is put in.
    const result = [...edits]
      .sort((a, b) => b.start - a.start || b.end - a.end)
      .reduce((text, edit) => text.slice(0, edit.start) + edit.text + text.slice(edit.end), source);
    if (meaning(parseDesignHtml(result)) !== meaning(expected)) refuse('unsafe_source', 'that change would not be read as asked; edit the source instead');
    return result;
  } catch (error: unknown) {
    if (error instanceof DesignTooComplexError) return refuse('too_complex', error.message);
    throw error;
  }
}

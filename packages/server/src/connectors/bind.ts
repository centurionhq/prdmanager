/**
 * Writes live data into a served screen (SDD-156, WO-1099). The page is already sanitized; a value only
 * ever becomes a text node or the value of one of `DATA_BINDABLE_ATTRIBUTES`, and the serializer escapes
 * both. Elements whose text is written out unescaped are never bound. What cannot be resolved says so:
 * the sample the design was drawn with is not left to pass for a number.
 */
import { DATA_BIND_ATTRIBUTE, DATA_BINDABLE_ATTRIBUTES, DATA_LIMITS, parseDataBinding } from '@prdm/contracts';
import { serialize, type DefaultTreeAdapterTypes } from 'parse5';
import { parseDesignHtml } from '../design/parse.js';

type Node = DefaultTreeAdapterTypes.ChildNode;
type Element = DefaultTreeAdapterTypes.Element;

export const NO_DATA = 'Sin dato';

/** `source → what it answered`. A source that is not here gave nothing. */
export type SourceData = ReadonlyMap<string, unknown>;

const UNESCAPED: ReadonlySet<string> = new Set(['style', 'script', 'noscript', 'iframe', 'xmp', 'plaintext', 'noembed', 'noframes', 'template']);
const BOUND_ATTRIBUTES = new Map<string, string>(DATA_BINDABLE_ATTRIBUTES.map((name) => [`${DATA_BIND_ATTRIBUTE}-${name}`, name]));

const bindsSomething = (html: string) => html.includes(DATA_BIND_ATTRIBUTE);

function walk(html: string, visit: (element: Element) => void): DefaultTreeAdapterTypes.Document {
  const document = parseDesignHtml(html);
  const stack: Node[] = [...document.childNodes].reverse();
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (!('tagName' in node)) continue;
    visit(node);
    for (let at = node.childNodes.length - 1; at >= 0; at -= 1) stack.push(node.childNodes[at]!);
  }
  return document;
}

const isBinding = (name: string) => name === DATA_BIND_ATTRIBUTE || BOUND_ATTRIBUTES.has(name);

export function boundSources(html: string): Set<string> {
  const sources = new Set<string>();
  if (!bindsSomething(html)) return sources;
  walk(html, (element) => {
    for (const { name, value } of element.attrs) {
      const binding = isBinding(name) ? parseDataBinding(value) : null;
      if (binding && sources.size < DATA_LIMITS.maxSources) sources.add(binding.source);
    }
  });
  return sources;
}

function lookup(text: string, data: SourceData): string {
  const binding = parseDataBinding(text);
  let value: unknown = binding && data.get(binding.source);
  for (const name of binding?.field ?? []) {
    value = typeof value === 'object' && value !== null && Object.hasOwn(value, name) ? (value as Record<string, unknown>)[name] : undefined;
  }
  const plain = typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value));
  if (!plain) return NO_DATA;
  return String(value)
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
    .slice(0, DATA_LIMITS.maxValueLength);
}

export function bindData(html: string, data: SourceData): string {
  if (!bindsSomething(html)) return html;
  let bindings = 0;
  const resolve = (text: string) => ((bindings += 1) > DATA_LIMITS.maxBindings ? NO_DATA : lookup(text, data));
  const document = walk(html, (element) => {
    for (const { name, value } of [...element.attrs]) {
      const target = BOUND_ATTRIBUTES.get(name);
      if (!target) continue;
      element.attrs = [...element.attrs.filter((attribute) => attribute.name !== target), { name: target, value: resolve(value) }];
    }
    const bound = element.attrs.find(({ name }) => name === DATA_BIND_ATTRIBUTE);
    if (bound && !UNESCAPED.has(element.tagName)) element.childNodes = [{ nodeName: '#text', value: resolve(bound.value), parentNode: element }];
  });
  return serialize(document);
}

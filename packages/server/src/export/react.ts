/**
 * A design as a React component (SDD-155; WO-1070). A static conversion of the sanitized screen's tree:
 * nothing of the design is evaluated, every text and every attribute value is written as a string literal, and
 * only elements and attribute names the sanitizer and this module know reach the code.
 */
import type { DefaultTreeAdapterTypes } from 'parse5';
import { parseDesignHtml } from '../design/parse.js';
import { entryScreen, screensOf, standaloneScreen, type DesignFiles, type DesignImages } from './html.js';

type Node = DefaultTreeAdapterTypes.ChildNode;
type Element = DefaultTreeAdapterTypes.Element;

const REACT_NAMES: Record<string, string> = {
  accept: 'accept', autocomplete: 'autoComplete', class: 'className', colspan: 'colSpan', datetime: 'dateTime', for: 'htmlFor',
  inputmode: 'inputMode', maxlength: 'maxLength', minlength: 'minLength', readonly: 'readOnly', rowspan: 'rowSpan', spellcheck: 'spellCheck',
  tabindex: 'tabIndex', viewbox: 'viewBox', 'xlink:href': 'xlinkHref', 'xmlns:xlink': 'xmlnsXlink',
};
const BOOLEANS = new Set(['disabled', 'hidden', 'multiple', 'open', 'readonly', 'required', 'reversed']);
const NAME = /^[A-Za-z_][A-Za-z0-9_.-]*(:[A-Za-z]+)?$/;
const VOID = new Set(['br', 'hr', 'img', 'input', 'wbr', 'col']);

const literal = (value: string): string => `{${JSON.stringify(value)}}`;

function propertyName(name: string): string {
  if (/^(data|aria)-/.test(name)) return name;
  // `stroke-width`, `clip-path`, `dominant-baseline`: SVG's presentation attributes, camelCased by React.
  return Object.hasOwn(REACT_NAMES, name) ? REACT_NAMES[name]! : name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
}

/** `;` separates declarations only outside quotes and parentheses. */
function declarations(style: string): string[] {
  const parts: string[] = [];
  let current = '';
  let quote = '';
  let depth = 0;
  for (const character of style) {
    if (quote) {
      if (character === quote) quote = '';
    } else if (character === '"' || character === "'") quote = character;
    else if (character === '(') depth += 1;
    else if (character === ')') depth -= 1;
    else if (character === ';' && depth <= 0) {
      parts.push(current);
      current = '';
      continue;
    }
    current += character;
  }
  return [...parts, current];
}

function styleObject(style: string): string {
  const entries = declarations(style).flatMap((declaration): [string, string][] => {
    const colon = declaration.indexOf(':');
    const property = declaration.slice(0, colon).trim();
    const value = declaration.slice(colon + 1).trim();
    if (colon < 0 || !property || !value) return [];
    const name = property.startsWith('--') ? property : property.toLowerCase().replace(/^-ms-/, 'ms-').replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
    return [[name, value]];
  });
  return `{${JSON.stringify(Object.fromEntries(entries))} as React.CSSProperties}`;
}

function attributes(element: Element): string {
  const tag = element.tagName;
  return element.attrs
    .flatMap(({ name: local, value, prefix }): string[] => {
      const name = prefix ? `${prefix}:${local}` : local;
      if (!NAME.test(name) || /^on/i.test(name) || name === 'selected') return [];
      if (name === 'style') return [` style=${styleObject(value)}`];
      if (name === 'value' && tag !== 'option' && tag !== 'button') return [` defaultValue=${literal(value)}`];
      if (name === 'checked') return [' defaultChecked={true}'];
      if (BOOLEANS.has(name)) return [` ${propertyName(name)}={true}`];
      return [` ${propertyName(name)}=${literal(value)}`];
    })
    .join('');
}

const textOf = (element: Element): string => element.childNodes.map((child) => ('value' in child ? child.value : '')).join('');

function convert(node: Node, indent: string): string[] {
  if (node.nodeName === '#text') {
    const value = (node as DefaultTreeAdapterTypes.TextNode).value;
    return value.trim() === '' ? (value === '' ? [] : [`${indent}{" "}`]) : [`${indent}${literal(value.replace(/\s+/g, ' '))}`];
  }
  if (!('tagName' in node) || !NAME.test(node.tagName)) return [];
  const tag = node.tagName;
  const attrs = attributes(node);
  if (tag === 'style') return [`${indent}<style${attrs}>${literal(textOf(node))}</style>`];
  if (tag === 'textarea') return [`${indent}<textarea${attrs} defaultValue=${literal(textOf(node))} />`];
  const children = VOID.has(tag) ? [] : node.childNodes.flatMap((child) => convert(child, `${indent}  `));
  return children.length === 0 ? [`${indent}<${tag}${attrs} />`] : [`${indent}<${tag}${attrs}>`, ...children, `${indent}</${tag}>`];
}

const elements = (nodes: readonly Node[], tag: string): Element[] =>
  nodes.filter((node): node is Element => 'tagName' in node && node.tagName === tag);

/** A PascalCase identifier from the design's title. */
export function componentName(title: string): string {
  const words = title.normalize('NFD').replace(/\p{M}/gu, '').split(/[^A-Za-z0-9]+/).filter(Boolean);
  const name = words.map((word) => word[0]!.toUpperCase() + word.slice(1)).join('').slice(0, 60);
  return /^[A-Z]/.test(name) ? name : `Design${name}`;
}

export function exportDesignReact(files: DesignFiles, title: string, images?: DesignImages, tokensCss?: string | null, deck?: boolean): { content: string; notes: string[] } {
  const entry = entryScreen(files);
  const root = elements(parseDesignHtml(standaloneScreen(files, entry, images, tokensCss, deck)).childNodes, 'html')[0]!;
  const head = elements(root.childNodes, 'head')[0]!;
  const body = elements(root.childNodes, 'body')[0]!;
  const content = [...elements(head.childNodes, 'style'), ...body.childNodes].flatMap((node) => convert(node, '      '));
  const code = [
    `export default function ${componentName(title)}() {`,
    '  return (',
    '    <>',
    ...content,
    '    </>',
    '  );',
    '}',
    '',
  ].join('\n');
  const others = screensOf(files).length - 1;
  return {
    content: code,
    notes: [
      'Conversión estática: sin estado ni eventos; los enlaces entre pantallas quedan inactivos.',
      ...(body.attrs.length > 0 ? ['Los atributos de <body> no forman parte del componente.'] : []),
      ...(others > 0 ? [`Se convirtió la pantalla ${entry}; las otras ${others} pantallas no van en este archivo.`] : []),
    ],
  };
}

/**
 * Contrast computed from a design's source (SDD-142, WO-965). It is not a rendering: only inline styles,
 * rules of one simple selector and custom properties of the root are followed, and only solid colors. Text
 * whose colors depend on anything else is counted as unresolved, never judged.
 */
import type { DefaultTreeAdapterTypes } from 'parse5';
import { DesignTooComplexError, parseDesignHtml } from './parse.js';
import { resolveDesignReference } from './sanitize.js';

type Element = DefaultTreeAdapterTypes.Element;
type Rgb = [number, number, number];

export interface ContrastIssue {
  path: string;
  elementId: string | null;
  ratio: number;
  required: number;
}

export interface ContrastReport {
  issues: ContrastIssue[];
  /** Pieces of text whose colors could not be worked out. */
  unresolved: number;
}

const MAX_ISSUES = 30;
/** A stylesheet is untrusted and every element is matched against every rule: past these it is not followed. */
const MAX_CSS_CHARS = 200_000;
const MAX_RULES = 500;
const MAX_SELECTOR_CHARS = 200;
const MAX_VALUE_CHARS = 1_000;
const MAX_VARIABLES = 200;
const NAMED: Record<string, Rgb> = {
  black: [0, 0, 0], white: [255, 255, 255], gray: [128, 128, 128], grey: [128, 128, 128], silver: [192, 192, 192], red: [255, 0, 0],
  green: [0, 128, 0], blue: [0, 0, 255], yellow: [255, 255, 0], orange: [255, 165, 0], navy: [0, 0, 128], purple: [128, 0, 128], teal: [0, 128, 128], maroon: [128, 0, 0],
};
const SKIPPED = new Set(['head', 'script', 'style', 'template', 'title', 'svg', 'noscript']);
const PROPERTIES = new Set(['color', 'background', 'background-color', 'background-image', 'font-size', 'font-weight']);
const HEADING_SIZES: Record<string, number> = { h1: 32, h2: 24, h3: 18.72, h4: 16, h5: 13.28, h6: 10.72 };
const SIMPLE_SELECTOR = /^(?:[a-z][a-z0-9-]*|\.[\w-]+|#[\w-]+|:root)$/i;

export function contrastRatio(a: Rgb, b: Rgb): number {
  const luminance = (rgb: Rgb) => {
    const [r, g, bl] = rgb.map((channel) => {
      const c = channel / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }) as Rgb;
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

interface Rule {
  selector: string;
  /** A complex selector: what its last part matches gets an unknown value instead of this one. */
  unsure: boolean;
  specificity: number;
  declarations: [string, string][];
}

function declarationsOf(block: string): [string, string][] {
  return block.split(';').flatMap((declaration): [string, string][] => {
    const at = declaration.indexOf(':');
    if (at < 0) return [];
    const name = declaration.slice(0, at).trim();
    return [[name.startsWith('--') ? name : name.toLowerCase(), declaration.slice(at + 1).replace(/!important/i, '').trim()]];
  });
}

/** What the last part of a complex selector matches, taken widely. */
const lastSimple = (selector: string): string => /[.#]?[A-Za-z_][\w-]*/.exec(selector.split(/[\s>+~]+/).at(-1)!)?.[0] ?? '';

function rulesOf(selectors: string, block: string): Rule[] {
  const declarations = declarationsOf(block).filter(([name]) => name.startsWith('--') || PROPERTIES.has(name));
  if (declarations.length === 0) return [];
  return selectors
    .split(';')
    .at(-1)!
    .split(',', MAX_RULES)
    .flatMap((written): Rule[] => {
      const selector = written.trim();
      if (selector.length > MAX_SELECTOR_CHARS) return [];
      const unsure = !SIMPLE_SELECTOR.test(selector);
      const last = unsure ? lastSimple(selector) : selector;
      const specificity = last.startsWith('#') ? 100 : last.startsWith('.') || last === ':root' ? 10 : 1;
      return last === '' ? [] : [{ selector: last, unsure, specificity, declarations }];
    });
}

/** Top-level rules only: what is inside an at-rule applies on conditions this does not evaluate. */
function parseRules(css: string): Rule[] {
  const rules: Rule[] = [];
  const text = css.replace(/\/\*[\s\S]*?(\*\/|$)/g, '');
  let depth = 0;
  let start = 0;
  let selectors = '';
  for (let at = 0; at < text.length && rules.length < MAX_RULES; at += 1) {
    if (text[at] === '{') {
      if (depth === 0) {
        selectors = text.slice(start, at);
        start = at + 1;
      }
      depth += 1;
    } else if (text[at] === '}') {
      depth -= 1;
      if (depth > 0) continue;
      const block = text.slice(start, at);
      start = at + 1;
      if (!selectors.includes('@')) rules.push(...rulesOf(selectors, block));
    }
  }
  return rules.slice(0, MAX_RULES).sort((a, b) => a.specificity - b.specificity);
}

const attr = (element: Element, name: string): string => element.attrs.find((candidate) => candidate.name === name)?.value ?? '';

function matches(element: Element, selector: string): boolean {
  if (selector === ':root') return element.tagName === 'html';
  if (selector.startsWith('.')) return attr(element, 'class').split(/\s+/).includes(selector.slice(1));
  if (selector.startsWith('#')) return attr(element, 'id') === selector.slice(1);
  return element.tagName === selector.toLowerCase();
}

/** `null` is a value that exists and cannot be worked out. */
type Declared = Map<string, string | null>;

function declared(element: Element, rules: readonly Rule[]): Declared {
  const values: Declared = new Map();
  for (const rule of rules.filter((candidate) => matches(element, candidate.selector))) {
    for (const [name, value] of rule.declarations) values.set(name, rule.unsure && PROPERTIES.has(name) ? null : value);
  }
  for (const [name, value] of declarationsOf(attr(element, 'style'))) values.set(name, value);
  return values;
}

/** `null` when it cannot be worked out, or grows past what a color or a size needs. */
function resolveVariables(value: string, variables: Declared, depth = 0): string | null {
  if (value.length > MAX_VALUE_CHARS) return null;
  if (!value.includes('var(')) return value;
  if (depth > 8) return null;
  let missing = false;
  let length = value.length;
  const replaced = value.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^()]*))?\)/g, (_, name: string, fallback: string | undefined) => {
    const found = variables.get(name) ?? fallback;
    if (found === undefined || found === null || (length += found.length) > MAX_VALUE_CHARS) {
      missing = true;
      return '';
    }
    return found;
  });
  return missing || replaced === value ? null : resolveVariables(replaced, variables, depth + 1);
}

/** The custom properties an element sees: its parent's, and a copy only when it declares its own. */
function inheritVariables(values: Declared, inherited: Declared): Declared {
  const own = [...values].filter(([name]) => name.startsWith('--'));
  return own.length === 0 ? inherited : new Map([...inherited, ...own].slice(0, MAX_VARIABLES));
}

function parseColor(value: string): Rgb | null {
  const text = value.trim().toLowerCase();
  if (NAMED[text]) return NAMED[text];
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(text);
  if (short) return short.slice(1).map((c) => Number.parseInt(c + c, 16)) as Rgb;
  const long = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/.exec(text);
  if (long) return long.slice(1).map((c) => Number.parseInt(c, 16)) as Rgb;
  const rgb = /^rgb\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})\s*\)$/.exec(text);
  return rgb ? (rgb.slice(1).map(Number) as Rgb) : null;
}

interface Style {
  color: Rgb | null;
  background: Rgb | null;
  size: number;
  bold: boolean;
  variables: Declared;
}

function sizeOf(value: string, inherited: number): number {
  const found = /^([\d.]+)(px|pt|rem|em|%)$/.exec(value.trim());
  if (!found) return inherited;
  const number = Number(found[1]);
  return number * { px: 1, pt: 4 / 3, rem: 16, em: inherited, '%': inherited / 100 }[found[2] as 'px' | 'pt' | 'rem' | 'em' | '%'];
}

function styleOf(element: Element, parent: Style, rules: readonly Rule[]): Style {
  const values = declared(element, rules);
  const variables = inheritVariables(values, parent.variables);
  const read = (name: string): string | null | undefined => {
    const value = values.get(name);
    return value === undefined || value === null ? value : resolveVariables(value, variables);
  };
  const color = read('color');
  const background = values.has('background-color') ? read('background-color') : read('background');
  const size = read('font-size');
  const weight = read('font-weight');
  const image = read('background-image');
  const painted = image !== undefined && image !== 'none';
  const transparent = background === undefined || background === 'transparent' || background === 'none' || background === 'inherit';
  return {
    variables,
    color: color === undefined || color === 'inherit' ? parent.color : color === null ? null : parseColor(color),
    background: painted ? null : transparent ? parent.background : background === null ? null : parseColor(background),
    size: size ? sizeOf(size, parent.size) : (HEADING_SIZES[element.tagName] ?? parent.size),
    bold: weight ? weight === 'bold' || Number(weight) >= 700 : parent.bold || element.tagName in HEADING_SIZES || element.tagName === 'b' || element.tagName === 'strong',
  };
}

const textOf = (element: Element): string => element.childNodes.map((child) => ('value' in child ? child.value : '')).join('');
const elementsOf = (nodes: readonly DefaultTreeAdapterTypes.ChildNode[]): Element[] => nodes.filter((node): node is Element => 'tagName' in node);

/** The screen's stylesheets as written, each linked file once. */
function collectCss(path: string, roots: readonly Element[], files: ReadonlyMap<string, string>): string {
  const sheets: string[] = [];
  const linked = new Set<string>();
  const visit = (element: Element): void => {
    if (element.tagName === 'style') sheets.push(textOf(element));
    else if (element.tagName === 'link' && attr(element, 'rel').toLowerCase() === 'stylesheet') {
      const target = resolveDesignReference(path, attr(element, 'href')) ?? '';
      if (!linked.has(target)) sheets.push(files.get(target) ?? '');
      linked.add(target);
    } else elementsOf(element.childNodes).forEach(visit);
  };
  roots.forEach(visit);
  return sheets.join('\n');
}

function judge(path: string, element: Element, style: Style, report: ContrastReport): void {
  if (textOf(element).trim() === '') return;
  if (!style.color || !style.background) {
    report.unresolved += 1;
    return;
  }
  const required = style.size >= 24 || (style.bold && style.size >= 18.66) ? 3 : 4.5;
  const ratio = contrastRatio(style.color, style.background);
  if (ratio < required && report.issues.length < MAX_ISSUES) {
    report.issues.push({ path, elementId: attr(element, 'data-cn-id') || null, ratio: Math.round(ratio * 100) / 100, required });
  }
}

export function checkContrast(sources: readonly { path: string; content: string }[]): ContrastReport {
  const files = new Map(sources.map((source) => [source.path, source.content]));
  const report: ContrastReport = { issues: [], unresolved: 0 };
  for (const { path, content } of sources.filter((source) => source.path.endsWith('.html'))) {
    let roots: Element[];
    try {
      roots = elementsOf(parseDesignHtml(content).childNodes);
    } catch (error: unknown) {
      if (!(error instanceof DesignTooComplexError)) throw error;
      report.unresolved += 1;
      continue;
    }
    const css = collectCss(path, roots, files);
    // Part of a cascade can say the opposite of the whole: what is too large to follow is not judged at all.
    if (css.length > MAX_CSS_CHARS) {
      report.unresolved += 1;
      continue;
    }
    const rules = parseRules(css);
    const walk = (element: Element, parent: Style): void => {
      if (SKIPPED.has(element.tagName)) return;
      const style = styleOf(element, parent, rules);
      judge(path, element, style, report);
      for (const child of elementsOf(element.childNodes)) walk(child, style);
    };
    for (const root of roots) walk(root, { color: [0, 0, 0], background: [255, 255, 255], size: 16, bold: false, variables: new Map() });
  }
  return report;
}

/**
 * What is checked before a design is delivered (PRD-046 R4.6, WO-921): every screen is a whole HTML
 * document, with no broken or external references and nothing that would be removed to serve it. The issues
 * go back to the agent to fix, so each one says where and what.
 */
import type { DesignKind } from '@prdm/contracts';
import type { DefaultTreeAdapterTypes } from 'parse5';
import { checkDeck, type DeckIssueCode } from './deck.js';
import { DesignTooComplexError, parseDesignHtml } from './parse.js';
import { HTML_ELEMENTS, resolveDesignReference, resolveImageReference, SVG_ELEMENTS, unescapeNames } from './sanitize.js';
import { without } from './without.js';

export type DesignIssueCode = 'no_screen' | 'incomplete_document' | 'script' | 'forbidden_element' | 'external_reference' | 'broken_reference' | 'too_complex' | DeckIssueCode;

export interface DesignIssue {
  path: string;
  code: DesignIssueCode;
  message: string;
}

export interface DesignSource {
  path: string;
  content: string;
}

const MAX_ISSUES = 50;
const REFERENCE_ATTRIBUTES = new Set(['href', 'src', 'srcset', 'poster', 'data', 'action', 'formaction', 'ping', 'background']);
const EXTERNAL = /^\s*(?:[a-z][a-z0-9+.-]*:|\/)/i;
const CSS_URL = /(?:url\(\s*["']?|@import\s+["'])([^"')\s]+)/gi;
/** What is inside an `image-set(`, where an address needs no `url()`; `type("…")` is a format, not an address. */
const CSS_IMAGE_SET = /image-set\(((?:[^()]|\([^()]*\))*)/gi;
const BARE_STRING = /(?<!type\(\s*)["']([^"']*)["']/gi;
/** SVG attributes that take `url()` as CSS does. */
const PAINT_ATTRIBUTES = new Set(['fill', 'stroke', 'filter', 'mask', 'clip-path', 'marker-start', 'marker-mid', 'marker-end']);

type Report = (code: DesignIssueCode, message: string) => void;

function checkReference(reference: string, path: string, files: ReadonlySet<string>, report: Report): void {
  const value = reference.trim();
  if (value === '' || value.startsWith('#') || /^data:(image|font)\//i.test(value)) return;
  if (EXTERNAL.test(value)) return report('external_reference', `"${value.slice(0, 80)}" points outside the design`);
  const target = resolveDesignReference(path, value);
  if (!target || !files.has(target)) report('broken_reference', `"${value.slice(0, 80)}" is not a file of the design`);
}

function checkCss(css: string, path: string, files: ReadonlySet<string>, report: Report): void {
  // Read as the preview reads it: an escaped letter is that letter.
  const named = unescapeNames(css);
  for (const [, reference] of named.matchAll(CSS_URL)) checkReference(reference!, path, files, report);
  for (const [, set] of named.matchAll(CSS_IMAGE_SET)) {
    // What is written with `url()` was read above.
    for (const [, reference] of set!.replace(/url\([^)]*\)/gi, '').matchAll(BARE_STRING)) checkReference(reference!, path, files, report);
  }
}

function checkElement(element: DefaultTreeAdapterTypes.Element, path: string, files: ReadonlySet<string>, report: Report): void {
  const { tagName } = element;
  if (tagName === 'script') return report('script', 'scripts do not run in a design; remove the <script>');
  const allowed = HTML_ELEMENTS.has(tagName) || SVG_ELEMENTS.has(tagName) || tagName === 'link' || tagName === 'meta';
  if (!allowed) return report('forbidden_element', `<${tagName}> is removed when the design is shown`);
  if (tagName === 'meta' && element.attrs.some(({ name }) => name === 'http-equiv')) return report('forbidden_element', '<meta http-equiv> is removed');
  for (const { name, value } of element.attrs) {
    if (name.startsWith('on')) report('script', `the "${name}" handler does not run; remove it`);
    // An attached image is not one of the design's files.
    else if (tagName === 'img' && name === 'src' && resolveImageReference(path, value)) continue;
    else if (REFERENCE_ATTRIBUTES.has(name)) checkReference(value, path, files, report);
    else if (name === 'style' || (PAINT_ATTRIBUTES.has(name) && SVG_ELEMENTS.has(tagName))) checkCss(value, path, files, report);
  }
  if (tagName === 'style') checkCss(element.childNodes.map((child) => ('value' in child ? child.value : '')).join(''), path, files, report);
}

function walk(nodes: readonly DefaultTreeAdapterTypes.ChildNode[], visit: (element: DefaultTreeAdapterTypes.Element) => void): void {
  for (const node of nodes) {
    if (!('tagName' in node)) continue;
    visit(node);
    walk(node.childNodes, visit);
  }
}

/** A document that was cut short, or never closed, parses without complaint; its source says so. */
function isWhole(source: string): boolean {
  // Comments are taken out first: a pattern that skips them backtracks exponentially over a run of them.
  const bare = without(source, '<!--', '-->').trim();
  return /^<!doctype html>/i.test(bare) && /<head[\s>]/i.test(bare) && /<body[\s>]/i.test(bare) && /<\/body>\s*<\/html>$/i.test(bare);
}

export interface ValidateOptions {
  max?: number;
  /** A deck's first screen is also checked for its slides. */
  kind?: DesignKind;
}

export function validateDesign(sources: readonly DesignSource[], { max = MAX_ISSUES, kind }: ValidateOptions = {}): DesignIssue[] {
  const files = new Set(sources.map((source) => source.path));
  const screens = sources.filter((source) => source.path.endsWith('.html'));
  const issues: DesignIssue[] = screens.length === 0 ? [{ path: 'index.html', code: 'no_screen', message: 'the design has no HTML screen' }] : [];
  for (const { path, content } of sources) {
    const report: Report = (code, message) => {
      issues.push({ path, code, message });
    };
    if (path.endsWith('.css')) checkCss(content, path, files, report);
    if (!path.endsWith('.html')) continue;
    if (!isWhole(content)) report('incomplete_document', 'it needs <!doctype html>, <head>, <body> and to end with </body></html>');
    try {
      walk(parseDesignHtml(content).childNodes, (element) => checkElement(element, path, files, report));
      if (kind === 'deck' && path === 'index.html') for (const { code, message } of checkDeck(content)) report(code, message);
    } catch (error: unknown) {
      if (!(error instanceof DesignTooComplexError)) throw error;
      report('too_complex', error.message);
    }
  }
  return issues.slice(0, max);
}

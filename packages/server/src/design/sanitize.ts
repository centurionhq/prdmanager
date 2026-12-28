/**
 * The second barrier of a design's preview (ADR-013 D5, WO-921). The first is the sandbox and the CSP of
 * the preview listener; those do not stop a frame from navigating itself, nor a browser from resolving a
 * hint, so the served HTML is rebuilt from an allowlist: only known elements and attributes survive, nothing
 * points outside the design, and the design's own stylesheets and images are embedded (D6).
 *
 * The source stored in the design is never touched: this is what is *served*.
 */
import { serialize, type DefaultTreeAdapterTypes } from 'parse5';
import { isDesignPath } from '@prdm/contracts';
import { DesignTooComplexError, parseDesignHtml } from './parse.js';

type Node = DefaultTreeAdapterTypes.ChildNode;
type Element = DefaultTreeAdapterTypes.Element;
type Attribute = Element['attrs'][number];

/** `path → content` of the design's files. */
export type DesignResources = ReadonlyMap<string, string>;

const HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

const words = (list: string) => new Set(list.split(' '));

export const HTML_ELEMENTS: ReadonlySet<string> = words(
  'html head body title style main header footer nav section article aside h1 h2 h3 h4 h5 h6 hgroup address p div span a br hr wbr pre code kbd samp var blockquote q cite ' +
    'em strong b i u s small mark sub sup del ins abbr dfn time data ruby rt rp bdi bdo ul ol li dl dt dd menu figure figcaption img picture ' +
    'table caption colgroup col thead tbody tfoot tr th td form fieldset legend label input textarea select option optgroup datalist button output progress meter ' +
    'details summary dialog search',
);

/** Shapes, text and paint. No `foreignObject`, `style`, `a`, `image`, `use` of another file, nor animation. */
export const SVG_ELEMENTS: ReadonlySet<string> = words(
  'svg g defs symbol use path rect circle ellipse line polyline polygon text tspan textPath linearGradient radialGradient stop pattern clipPath mask marker title desc filter feGaussianBlur feOffset feMerge feMergeNode feFlood feComposite feColorMatrix feDropShadow feBlend',
);

const HTML_ATTRIBUTES = words(
  'accept alt autocomplete checked cite class cols colspan datetime dir disabled for headers height hidden high id inputmode label lang list low max maxlength min minlength multiple name open optimum pattern placeholder readonly required reversed role rows rowspan scope selected size span spellcheck start step style tabindex title translate type value width wrap',
);

const SVG_ATTRIBUTES = words(
  'aria-hidden aria-label class clip-path clip-rule clipPathUnits color cx cy d dominant-baseline dx dy fill fill-opacity fill-rule filter flood-color flood-opacity font-family font-size font-weight focusable fx fy gradientTransform gradientUnits height id in in2 letter-spacing marker-end marker-mid marker-start markerHeight markerUnits markerWidth mask maskUnits mode offset opacity operator orient patternTransform patternUnits points preserveAspectRatio r refX refY result role rx ry stdDeviation stop-color stop-opacity stroke stroke-dasharray stroke-dashoffset stroke-linecap stroke-linejoin stroke-miterlimit stroke-opacity stroke-width style text-anchor transform type values vector-effect viewBox width x x1 x2 xmlns y y1 y2',
);

const SAFE_DATA_URL = /^data:(image\/(png|jpeg|gif|webp|svg\+xml|avif)|font\/(woff2?|ttf|otf))[;,]/i;
const FRAGMENT = /^#[A-Za-z0-9_\-.:]*$/;

/** `reference` as seen from the file at `from`, as a path inside the design; `null` if it is not one. */
export function resolveDesignReference(from: string, reference: string): string | null {
  const bare = reference.trim().split(/[?#]/)[0]!;
  if (bare === '' || bare.startsWith('/') || bare.includes(':') || bare.includes('\\')) return null;
  const segments = from.split('/').slice(0, -1);
  for (const segment of bare.split('/')) {
    if (segment === '.') continue;
    if (segment === '..') {
      if (segments.pop() === undefined) return null;
    } else segments.push(segment);
  }
  const path = segments.join('/');
  return isDesignPath(path) ? path : null;
}

/** An escaped letter or hyphen is that letter: written out, so `u\72l(` cannot pass for something else. */
function unescapeNames(css: string): string {
  return css.replace(/\\(?:([0-9a-f]{1,6})[ \t\n]?|([^\n]))/gi, (escape, hex: string | undefined, literal: string | undefined) => {
    const character = hex ? String.fromCodePoint(Math.min(Number.parseInt(hex, 16), 0x10ffff)) : literal!;
    return /^[a-z-]$/i.test(character) ? character : escape;
  });
}

/** A whole `url()` and its target. Every part is bounded or excludes what follows it: no backtracking. */
const URL_FUNCTION = /url\([ \t\n\r\f]{0,16}(?:"([^"\\\n\r\f]*)"|'([^'\\\n\r\f]*)'|([^"'()\\ \t\n\r\f]*))[ \t\n\r\f]{0,16}\)/iy;

/**
 * Keeps only `url()`s that are written out whole and stay inside the document. Anything else is made to mean
 * nothing: an unsafe target is emptied, and a `url(` that does not close cleanly becomes a function no
 * browser knows, which takes what follows with it.
 */
export function sanitizeCss(css: string): string {
  // A space where an `@import` was, so that what is around it cannot join into another one, or into an
  // `image-set(`, which fetches bare strings and so is renamed to a function no browser knows.
  const named = unescapeNames(css)
    .replace(/@import\b[^;]*;?/gi, ' ')
    .replace(/image-set\(/gi, 'removed(');
  const opening = /url\(/gi;
  let result = '';
  let copied = 0;
  for (let found = opening.exec(named); found; found = opening.exec(named)) {
    URL_FUNCTION.lastIndex = found.index;
    const whole = URL_FUNCTION.exec(named);
    const target = (whole?.[1] ?? whole?.[2] ?? whole?.[3] ?? '').trim();
    if (whole && (SAFE_DATA_URL.test(target) || FRAGMENT.test(target))) {
      opening.lastIndex = URL_FUNCTION.lastIndex;
      continue;
    }
    result += named.slice(copied, found.index) + (whole ? 'url("")' : 'removed(');
    copied = whole ? URL_FUNCTION.lastIndex : opening.lastIndex;
    opening.lastIndex = copied;
  }
  return (result + named.slice(copied)).replace(/<\//g, '<\\/');
}

interface Context {
  path: string;
  resources: DesignResources;
}

function imageSource(value: string, { path, resources }: Context): string | null {
  if (SAFE_DATA_URL.test(value.trim())) return value.trim();
  const target = resolveDesignReference(path, value);
  if (!target?.endsWith('.svg')) return null;
  const content = resources.get(target);
  return content === undefined ? null : `data:image/svg+xml;base64,${Buffer.from(content, 'utf8').toString('base64')}`;
}

/** A link never leads anywhere by itself (D5): a fragment stays, another screen of the design is left for
 * the bridge to open, and anything else is dropped. */
function linkAttributes(value: string, context: Context): Attribute[] {
  if (FRAGMENT.test(value.trim())) return [{ name: 'href', value: value.trim() }];
  const target = resolveDesignReference(context.path, value);
  const inert = { name: 'href', value: '#' };
  return target?.endsWith('.html') && context.resources.has(target) ? [inert, { name: 'data-cn-href', value: target }] : [inert];
}

function htmlAttributes(element: Element, context: Context): Attribute[] {
  return element.attrs.flatMap((attribute): Attribute[] => {
    const { name, value } = attribute;
    if (attribute.prefix) return [];
    if (name === 'href') return element.tagName === 'a' ? linkAttributes(value, context) : [];
    if (name === 'src') {
      const source = element.tagName === 'img' ? imageSource(value, context) : null;
      return source === null ? [] : [{ name, value: source }];
    }
    if (name === 'style') return [{ name, value: sanitizeCss(value) }];
    // `data-cn-href` is this module's own: the design cannot bring one.
    if (name === 'data-cn-href') return [];
    return HTML_ATTRIBUTES.has(name) || /^(data|aria)-[a-z0-9_.-]+$/.test(name) ? [attribute] : [];
  });
}

function svgAttributes(element: Element): Attribute[] {
  return element.attrs.flatMap((attribute): Attribute[] => {
    const { name, value, prefix } = attribute;
    // `href` / `xlink:href`: only to something in this same document.
    if (name === 'href') return FRAGMENT.test(value.trim()) ? [attribute] : [];
    if (prefix === 'xmlns') return [attribute];
    if (prefix) return [];
    const known = SVG_ATTRIBUTES.has(name) || /^data-(?!cn-href)[a-z0-9_.-]+$/.test(name);
    if (!known) return [];
    // Presentation attributes take `url()` too.
    return [{ name, value: sanitizeCss(value) }];
  });
}

const text = (value: string, parentNode: Element): DefaultTreeAdapterTypes.TextNode => ({ nodeName: '#text', value, parentNode });

function textContent(element: Element): string {
  return element.childNodes.map((child) => ('value' in child ? child.value : '')).join('');
}

function styleElement(element: Element, css: string, attrs: Attribute[]): Element {
  const style: Element = { ...element, nodeName: 'style', tagName: 'style', namespaceURI: element.namespaceURI, attrs, childNodes: [] };
  style.childNodes = [text(sanitizeCss(css), style)];
  return style;
}

/** A stylesheet of the design becomes a `<style>`; every other `<link>` is a request out and is dropped. */
function stylesheet(link: Element, context: Context): Element | null {
  const attribute = (name: string) => link.attrs.find((candidate) => candidate.name === name)?.value;
  if (attribute('rel')?.trim().toLowerCase() !== 'stylesheet') return null;
  const target = resolveDesignReference(context.path, attribute('href') ?? '');
  const css = target?.endsWith('.css') ? context.resources.get(target) : undefined;
  return css === undefined ? null : styleElement(link, css, []);
}

/** The encoding and the viewport; any other `<meta>` may be a redirect or a hint to fetch. */
function isHarmlessMeta({ attrs }: Element): boolean {
  const viewport = attrs.some(({ name, value }) => name === 'name' && value.toLowerCase() === 'viewport');
  return attrs.every(({ name }) => (viewport ? name === 'name' || name === 'content' : name === 'charset'));
}

/** Whether the element itself would be in what is served; a `<link>` or a `<meta>` is nothing to see. */
export function survivesSanitizing({ tagName, namespaceURI }: Element): boolean {
  return namespaceURI === SVG_NAMESPACE ? SVG_ELEMENTS.has(tagName) : namespaceURI === HTML_NAMESPACE && HTML_ELEMENTS.has(tagName);
}

function clean(node: Node, context: Context): Node | null {
  if (node.nodeName === '#text') return node;
  if (node.nodeName === '#documentType') return { ...(node as DefaultTreeAdapterTypes.DocumentType), name: 'html', publicId: '', systemId: '' };
  // Comments carry nothing a preview needs and are where parsers disagree.
  if (!('tagName' in node)) return null;
  const element = node;
  if (element.namespaceURI === SVG_NAMESPACE) {
    if (!SVG_ELEMENTS.has(element.tagName)) return null;
    return { ...element, attrs: svgAttributes(element), childNodes: cleanAll(element.childNodes, context) as Node[] };
  }
  if (element.namespaceURI !== HTML_NAMESPACE) return null;
  if (element.tagName === 'link') return stylesheet(element, context);
  if (element.tagName === 'meta') return isHarmlessMeta(element) ? element : null;
  if (!HTML_ELEMENTS.has(element.tagName)) return null;
  const attrs = htmlAttributes(element, context);
  if (element.tagName === 'style') return styleElement(element, textContent(element), attrs);
  return { ...element, attrs, childNodes: cleanAll(element.childNodes, context) };
}

function cleanAll(nodes: readonly Node[], context: Context): Node[] {
  return nodes.map((node) => clean(node, context)).filter((node): node is Node => node !== null);
}

const TOO_COMPLEX = '<!DOCTYPE html><html><head></head><body><p>Este diseño es demasiado complejo para mostrarlo.</p></body></html>';

/** The HTML to serve for the design file at `path`, standing alone. */
export function sanitizeDesignHtml(html: string, path: string, resources: DesignResources = new Map()): string {
  let document: DefaultTreeAdapterTypes.Document;
  try {
    document = parseDesignHtml(html);
  } catch (error: unknown) {
    if (error instanceof DesignTooComplexError) return TOO_COMPLEX;
    throw error;
  }
  document.childNodes = cleanAll(document.childNodes, { path, resources });
  return serialize(document);
}

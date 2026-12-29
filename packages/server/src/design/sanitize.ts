/**
 * The second barrier of a design's preview (ADR-013 D5, WO-921). The first is the sandbox and the CSP of
 * the preview listener; those do not stop a frame from navigating itself, nor a browser from resolving a
 * hint, so the served HTML is rebuilt from an allowlist: only known elements and attributes survive, nothing
 * points outside the design, and the design's own stylesheets and images are embedded (D6).
 *
 * The source stored in the design is never touched: this is what is *served*.
 */
import { serialize, type DefaultTreeAdapterTypes } from 'parse5';
import { DESIGN_LIMITS, isDesignPath } from '@prdm/contracts';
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

/** SMIL, kept only when it changes paint or geometry (WO-1094): never a link, a handler, a style or a name. */
const ANIMATION_ELEMENTS = words('animate animateMotion animateTransform set mpath');

const ANIMATABLE = words(
  'color cx cy d dx dy fill fill-opacity flood-color flood-opacity fx fy height offset opacity points r rx ry stdDeviation stop-color stop-opacity stroke stroke-dasharray stroke-dashoffset stroke-miterlimit stroke-opacity stroke-width transform viewBox width x x1 x2 y y1 y2',
);

const ANIMATION_ATTRIBUTES = words(
  'accumulate additive attributeName attributeType begin by calcMode dur end fill from id keyPoints keySplines keyTimes max min path repeatCount repeatDur restart rotate to type values',
);

/** Shapes, text and paint. No `foreignObject`, `style`, `a`, `image`, nor `use` of another file. */
export const SVG_ELEMENTS: ReadonlySet<string> = words(
  'animate animateMotion animateTransform set mpath svg g defs symbol use path rect circle ellipse line polyline polygon text tspan textPath linearGradient radialGradient stop pattern clipPath mask marker title desc filter feGaussianBlur feOffset feMerge feMergeNode feFlood feComposite feColorMatrix feDropShadow feBlend',
);

const HTML_ATTRIBUTES = words(
  'accept alt autocomplete checked cite class cols colspan datetime dir disabled for headers height hidden high id inputmode label lang list low max maxlength min minlength multiple name open optimum pattern placeholder readonly required reversed role rows rowspan scope selected size span spellcheck start step style tabindex title translate type value width wrap',
);

const SVG_ATTRIBUTES = words(
  'aria-hidden aria-label class clip-path clip-rule clipPathUnits color cx cy d dominant-baseline dx dy fill fill-opacity fill-rule filter flood-color flood-opacity font-family font-size font-weight focusable fx fy gradientTransform gradientUnits height id in in2 letter-spacing marker-end marker-mid marker-start markerHeight markerUnits markerWidth mask maskUnits mode offset opacity operator orient patternTransform patternUnits points preserveAspectRatio r refX refY result role rx ry stdDeviation stop-color stop-opacity stroke stroke-dasharray stroke-dashoffset stroke-linecap stroke-linejoin stroke-miterlimit stroke-opacity stroke-width style text-anchor transform type values vector-effect viewBox width x x1 x2 xmlns y y1 y2',
);

const MAX_ATTACHED_BYTES = 16 * 1024 * 1024;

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

const IMAGE_PATH = /^assets\/[A-Za-z0-9_][A-Za-z0-9._-]{0,120}\.(png|jpg|gif|webp|svg)$/;

/** `reference` as an attached image of the design (`assets/<name>`), seen from the file at `from`. */
export function resolveImageReference(from: string, reference: string): string | null {
  const bare = reference.trim();
  const path = from.includes('/') || !bare.startsWith('./') ? bare : bare.slice(2);
  return IMAGE_PATH.test(path) ? path : null;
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
  /** Images attached to the design, by the path the screen names them with. */
  images: ReadonlyMap<string, string>;
  /** What has been taken from other files so far, in this one screen. */
  embedded: { bytes: number; attachedBytes: number; stylesheets: Set<string>; images: Map<string, string> };
}

/** Counts every copy: a screen can name one file as often as its own size allows. */
function embed(content: string, { embedded }: Context): string {
  embedded.bytes += Buffer.byteLength(content, 'utf8');
  if (embedded.bytes > DESIGN_LIMITS.maxTotalBytes) throw new DesignTooComplexError();
  return content;
}

/** Attached images have a budget of their own, counted per copy too: they are far larger than a design's text. */
function embedAttached(source: string, { embedded }: Context): string {
  embedded.attachedBytes += source.length;
  if (embedded.attachedBytes > MAX_ATTACHED_BYTES) throw new DesignTooComplexError();
  return source;
}

function imageSource(value: string, context: Context): string | null {
  if (SAFE_DATA_URL.test(value.trim())) return value.trim();
  const attached = resolveImageReference(context.path, value);
  const image = attached === null ? undefined : context.images.get(attached);
  if (image !== undefined) return embedAttached(image, context);
  const target = resolveDesignReference(context.path, value);
  if (!target?.endsWith('.svg')) return null;
  const content = context.resources.get(target);
  if (content === undefined) return null;
  let source = context.embedded.images.get(target);
  if (source === undefined) {
    source = `data:image/svg+xml;base64,${Buffer.from(content, 'utf8').toString('base64')}`;
    context.embedded.images.set(target, source);
  }
  return embed(source, context);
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
    if (name === 'data-cn-href' || name === 'data-cn-motion') return [];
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
    const allowed = ANIMATION_ELEMENTS.has(element.tagName) ? ANIMATION_ATTRIBUTES : SVG_ATTRIBUTES;
    const known = allowed.has(name) || /^data-(?!cn-(href|motion))[a-z0-9_.-]+$/.test(name);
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
  // Once each: linking a stylesheet again adds nothing to the screen but its weight.
  if (css === undefined || context.embedded.stylesheets.has(target!)) return null;
  context.embedded.stylesheets.add(target!);
  return styleElement(link, embed(css, context), []);
}

/** The encoding and the viewport; any other `<meta>` may be a redirect or a hint to fetch. */
function isHarmlessMeta({ attrs }: Element): boolean {
  const viewport = attrs.some(({ name, value }) => name === 'name' && value.toLowerCase() === 'viewport');
  return attrs.every(({ name }) => (viewport ? name === 'name' || name === 'content' : name === 'charset'));
}

/** An animation that could rewrite anything but paint or geometry is removed whole, not attribute by
 * attribute: without its `attributeName` it might still mean something. */
function isUnsafeAnimation(element: Element): boolean {
  if (!ANIMATION_ELEMENTS.has(element.tagName) || element.tagName === 'mpath') return false;
  const target = element.attrs.find(({ name }) => name === 'attributeName')?.value;
  if (target !== undefined) {
    if (element.tagName === 'animateTransform' ? target !== 'transform' : !ANIMATABLE.has(target)) return true;
  } else if (element.tagName !== 'animateMotion') return true;
  // Control characters and spaces are what a URL parser ignores.
  return element.attrs.some(({ name, value }) => /^(from|to|by|values)$/.test(name) && /(javascript|vbscript|data):/i.test(value.replace(/[\u0000-\u0020]/g, '')));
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
    if (!SVG_ELEMENTS.has(element.tagName) || isUnsafeAnimation(element)) return null;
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

/** The files of the design that serving the screen at `path` may embed (SDD-159 H2): the only ones to read. */
export function embeddedReferences(html: string, path: string): ReadonlySet<string> {
  const references = new Set<string>();
  const visit = (nodes: readonly Node[]): void => {
    for (const node of nodes) {
      if (!('tagName' in node)) continue;
      const attribute = node.tagName === 'link' ? 'href' : node.tagName === 'img' ? 'src' : null;
      const value = attribute && node.attrs.find(({ name }) => name === attribute)?.value;
      const target = value ? (resolveImageReference(path, value) ?? resolveDesignReference(path, value)) : null;
      if (target) references.add(target);
      visit(node.childNodes);
    }
  };
  try {
    visit(parseDesignHtml(html).childNodes);
  } catch (error: unknown) {
    if (!(error instanceof DesignTooComplexError)) throw error;
  }
  return references;
}

export const TOO_COMPLEX = '<!DOCTYPE html><html><head></head><body><p>Este diseño es demasiado complejo para mostrarlo.</p></body></html>';

/** The HTML to serve for the design file at `path`, standing alone. */
export function sanitizeDesignHtml(html: string, path: string, resources: DesignResources = new Map(), images: ReadonlyMap<string, string> = new Map()): string {
  try {
    const document = parseDesignHtml(html);
    document.childNodes = cleanAll(document.childNodes, { path, resources, images, embedded: { bytes: 0, attachedBytes: 0, stylesheets: new Set(), images: new Map() } });
    return serialize(document);
  } catch (error: unknown) {
    if (error instanceof DesignTooComplexError) return TOO_COMPLEX;
    throw error;
  }
}

/** A file read as XML keeps none of the HTML a `<title>` or `<desc>` may hold: written out unescaped there,
 * it would read back as markup of its own. */
function onlySvg(element: Element): Element {
  const childNodes = element.childNodes.flatMap((child): Node[] => {
    if (!('tagName' in child)) return [child];
    return child.namespaceURI === SVG_NAMESPACE ? [onlySvg(child)] : [];
  });
  if (element.tagName !== 'style') return { ...element, childNodes };
  return { ...element, childNodes: childNodes.map((child) => ('value' in child ? { ...child, value: sanitizeCss(child.value) } : child)) };
}

/** An uploaded SVG rebuilt from the same allowlist as the SVG of a screen, as a standalone XML image; `null`
 * if it holds none or is too complex to clean. */
export function sanitizeSvg(source: string): string | null {
  try {
    // Read from the end, so that neither taking nor adding moves the rest.
    const stack: Node[] = [...parseDesignHtml(source).childNodes].reverse();
    while (stack.length > 0) {
      const node = stack.pop()!;
      if (!('tagName' in node)) continue;
      if (node.tagName === 'svg' && node.namespaceURI === SVG_NAMESPACE) {
        const context = { path: 'image.svg', resources: new Map<string, string>(), images: new Map<string, string>(), embedded: { bytes: 0, attachedBytes: 0, stylesheets: new Set<string>(), images: new Map<string, string>() } };
        const svg = onlySvg(clean(node, context) as Element);
        if (!svg.attrs.some(({ name, prefix }) => name === 'xmlns' && !prefix)) svg.attrs = [{ name: 'xmlns', value: SVG_NAMESPACE }, ...svg.attrs];
        // XML knows no `&nbsp;`, which the HTML serializer writes.
        return serialize({ nodeName: '#document-fragment', childNodes: [svg] }).replaceAll('&nbsp;', '&#160;');
      }
      for (let at = node.childNodes.length - 1; at >= 0; at -= 1) stack.push(node.childNodes[at]!);
    }
    return null;
  } catch (error: unknown) {
    if (error instanceof DesignTooComplexError) return null;
    throw error;
  }
}

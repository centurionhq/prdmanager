/**
 * The cases of the differential: the repo's own screens, variations of them and random markup and CSS. The same
 * seed gives the same cases.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

export const ROOT = resolve(import.meta.dirname, '../../..');

export interface Case {
  group: string;
  name: string;
  source: string;
  previous?: string;
  path: string;
  resources: Record<string, string>;
  images: Record<string, string>;
}

function walk(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === 'node_modules' || entry.name === 'dist') return [];
    const path = join(directory, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
}

export function realCases(): Case[] {
  const roots = ['packages/design-content', 'design', 'packages/app/index.html', 'packages/server/tests/fixtures/malicious-design'];
  const files = roots.flatMap((root) => (root.endsWith('.html') ? [join(ROOT, root)] : walk(join(ROOT, root))));
  return files
    .filter((file) => file.endsWith('.html') || file.endsWith('.svg'))
    .map((file) => {
      const source = readFileSync(file, 'utf8');
      // Only the ones it names: the sanitizer reads no other.
      const siblings = walk(dirname(file)).filter((other) => other !== file && /\.(css|svg|html)$/.test(other) && source.includes(relative(dirname(file), other)));
      const resources = Object.fromEntries(siblings.map((other) => [relative(dirname(file), other), readFileSync(other, 'utf8')]));
      const name = relative(ROOT, file);
      return { group: name.includes('malicious') ? 'malicious' : 'repo', name, source, path: 'index.html', resources, images: {} };
    });
}

let state = 1;

export function seed(value: number): void {
  state = value >>> 0 || 1;
}
export const random = (below: number): number => {
  state ^= state << 13;
  state >>>= 0;
  state ^= state >>> 17;
  state ^= state << 5;
  state >>>= 0;
  return state % below;
};
export const pick = <T>(list: readonly T[]): T => list[random(list.length)]!;

export const TAGS = 'html head body div p span a b i u em strong font nobr s table tbody thead tr td th caption colgroup col ul ol li dl dt dd h1 h2 h6 form input button select option optgroup textarea pre listing br hr img image wbr svg g path foreignObject foreignobject desc title math mi annotation-xml mtext template style script noscript iframe xmp noembed plaintext meta link base frameset frame marquee object applet section article aside footer header nav main address details summary dialog ruby rt rp menu center keygen search picture source animate set use animateMotion mpath linearGradient sarcasm'.split(' ');
export const ATTRS = ['id', 'class', 'data-cn-id', 'style', 'href', 'src', 'alt', 'title', 'onclick', 'onerror', 'viewbox', 'viewBox', 'xlink:href', 'xmlns', 'xmlns:xlink', 'xml:lang', 'encoding', 'type', 'name', 'content', 'charset', 'rel', 'attributeName', 'values', 'to', 'fill', 'data-x', 'aria-label', 'formaction', 'srcdoc', 'data-cn-href', 'color', 'face', 'shadowrootmode', 'ID', 'a"b', '=x', 'é'];
export const VALUES = ['', 'a', 'cn-1', 'x y', '#f', 'javascript:alert(1)', 'https://x.test/a', 'a.css', 'other.html', '../x', 'data:image/png;base64,AA==', 'url(http://x.test/)', "u\\72l('//x')", '@import "x";', 'image-set("x" 1x)', 'color: red; background: url(#a)', '&amp;', '&lt;script&gt;', '&nbsp;', '&#x41;', '&notin', '"', "'", '<', '>', '\u00a0', '😀', 'ñ', 'text/html', 'stylesheet', 'viewport', 'transform', 'href', 'fill'];
const TEXTS = ['a', 'hola mundo', ' ', '\n', '\n\n  ', '\t', '\r\n', '\r', '\u0000', '&amp;', '&', '&lt', '&#32;', '&#10;', '&#0;', '&notit;', '<', '</', '<!', '>', '😀', 'ñandú', '\u00a0', '\ufeff', '{color:red}', 'url("x")', '/*', '*/'];

export function startTag(): string {
  const attrs = Array.from({ length: random(4) }, () => {
    const name = pick(ATTRS);
    if (random(5) === 0) return name;
    const value = pick(VALUES);
    const quote = pick(['"', "'", '']);
    return `${name}=${quote}${quote === '' ? value.replace(/[\s>]/g, '') || 'v' : value.split(quote).join('')}${quote}`;
  });
  return `<${pick(TAGS)}${attrs.map((attr) => ` ${attr}`).join('')}${random(12) === 0 ? '/' : ''}>`;
}

export const piece = (): string => {
  const kind = random(20);
  if (kind < 8) return startTag();
  if (kind < 13) return `</${pick(TAGS)}>`;
  if (kind < 18) return pick(TEXTS);
  return pick(['<!-- c -->', '<!DOCTYPE html>', '<![CDATA[x<y]]>', '<?x?>', '<!x>', '</>', '<', '<div', '<!--', '</br>', '</p>']);
};

export const soupCase = (at: number): Case => ({
  group: 'soup',
  name: `soup-${at}`,
  source: (random(3) === 0 ? '<!DOCTYPE html><html><head></head><body>' : '') + Array.from({ length: 1 + random(30) }, piece).join(''),
  path: 'index.html',
  resources: { 'a.css': 'a{background:url(//x.test)}', 'other.html': '<p>x</p>' },
  images: { 'assets/a.png': 'data:image/png;base64,AA==' },
});

export function mutate(source: string): string {
  let result = source;
  for (let n = 1 + random(4); n > 0; n -= 1) {
    const at = random(result.length + 1);
    const length = 1 + random(60);
    const kind = random(4);
    const insert = kind === 0 ? '' : kind === 1 ? piece() : kind === 2 ? result.slice(random(result.length), undefined).slice(0, length) : pick(['"', "'", '<', '>', '=', '/', ' ']);
    result = result.slice(0, at) + insert + result.slice(kind === 0 || random(3) === 0 ? at + length : at);
  }
  // A surrogate cut in half cannot travel to Rust, nor be stored.
  return result.replace(/\p{Surrogate}/gu, '?');
}


/** A deck written loosely: slides, notes and titles where they go and where they do not. */
export function deckSource(): string {
  const slide = (): string => {
    const notes = random(2) === 0 ? `<aside class="notes">nota ${random(9)}<aside class="notes">dentro</aside></aside>` : '';
    const heading = random(2) === 0 ? `<h${1 + random(6)}> Título  ${random(9)} </h${1 + random(6)}>` : '';
    const id = pick(['a', 'b', 'c', 'd', 'uno-copia', '', '1x', 'ñ']);
    const closing = random(12) === 0 ? '' : pick(['</section>', '</SECTION >', '</section>']);
    return `<section class="${pick(['slide', 'slide x', ' slide\t', 'other'])}" id="${id}" data-cn-id="cn-${random(20)}">${heading}<p data-cn-id='cn-${random(99)}' id=p>texto ñ😀 ${random(9)}</p>${notes}${random(8) === 0 ? piece() : ''}${closing}`;
  };
  const newline = pick(['\n  ', '\r\n', '', ' ']);
  const slides = Array.from({ length: random(5) }, slide).join(newline);
  return `<!DOCTYPE html><html><head></head><body>${newline}${slides}${random(6) === 0 ? '<div><section class="slide" id="z"></section></div><aside class="notes">suelta</aside>' : ''}${newline}</body></html>`;
}

const CSS = [':root', 'html', 'body', '.a', '#b', 'p.a:hover', 'div > p', '[data-theme="x"]', '@media (min-width: 1px)', '@supports (a: b)', '@font-face', '{', '}', '{', '}', ':', ';', ';', '--x', '--accent', 'color', 'background', 'border-left', 'border-radius', 'text-transform', 'letter-spacing', 'font-family', '#fff', '#6366f1', '#a855f7aa', '#06b6d4', '#3b82f6', '#12', '#abcde', '#fffg', 'rgb(1, 2, 3)', 'rgba(0,0,0,.5)', 'hsl(250 80% 60% / 50%)', 'hsl(x y z)', 'rgb(50% 50% 50%)', 'linear-gradient(90deg, blue, cyan)', 'var(--x)', 'url(#a)', 'url( x', '"a;}"', "'", '\\', '/*', '*/', '<!--', '-->', '!', 'important', ' !important', '4px solid red', '8px', '0', '1em', '0.01em', 'uppercase', 'red', 'Inter, sans-serif', '(', ')', '[', ']', ' ', '\n', '\r\n', '\u00a0', '\u0085', 'ñ', '😀', ','];
export const cssSoup = (): string => Array.from({ length: 1 + random(60) }, () => pick(CSS) + (random(3) === 0 ? ' ' : '')).join('');

const COPY = ['Lorem ipsum', 'dolor sit amet', 'Feature One', 'Característica 2', 'texto de relleno', '10x faster', '3 veces más', '99,9% de uptime', 'zero-downtime', '100 × mejor', '<li>🚀 ya</li>', '<h2 class="icon">✔️</h2>', '<span_x>🚀</span_x>', '<img src="https://picsum.photos/1">', '<p style="color: #6366f1; text-transform: uppercase">A</p>', "<a style='border-left: 3px solid; border-radius: 4px'>", '<!-- lorem ipsum -->', '<script>lorem ipsum</script>', 'ordinary words'];
export const lintScreen = (): string => `<style>${cssSoup()}</style>${Array.from({ length: random(6) }, () => pick(COPY)).join(' ')}<STYLE>${cssSoup()}</style>`;

export const VALUES_OF_TOKENS = ['#000', '#12345678', 'red', 'rgb(1 2 3)', 'hsl(1, 2%, 3%)', '12px', '0', '1.5', '200ms', '"Inter Tight", serif', 'Inter', '0 1px 2px #0003', 'none', 'inset 0 0 4px red, 0 0 1px', '4px 8px', '50%', 'url(x)', 'a;b', ' 1px', '1px}', 'rgb(1)', 'ñ', ''];

/** What the repo's screens do not do: other files embedded, links between screens and uploaded drawings. */
export const embedded: Case[] = [
  '<link rel="stylesheet" href="a.css"><link rel="STYLESHEET " href="./a.css"><link rel=stylesheet href="../a.css"><link rel=preload href=a.css><p>x</p>',
  '<img src="assets/a.png"><img src="./assets/a.png"><img src=" icon.svg "><img src="icon.svg?v=1"><img src="nada.svg"><img src="data:image/png;base64,AA=="><img src="data:text/html,x">',
  '<a href="other.html">a</a><a href="other.html#x">b</a><a href=" #s ">c</a><a href="missing.html">d</a><a href="//x.test">e</a><a data-cn-href="other.html">f</a>',
  '<style>@IMPORT url(x);a{b:url( "#f" )}c{d:u\\52l(//x)}e{f:image-SET("x" 1x)}g{h:url(data:font/woff2;base64,AA) url("http://x")}</style><p style="a:url(\'x)">y</style></p>',
  '<svg><title><b>no</b>&nbsp;t</title><desc><p>no</p></desc><style>a{b:url(//x)}</style><a href="#x"><path/></a><use href="#a"/><use xlink:href="b.svg#a"/><animate attributeName="href" values="javascript:x"/><animate attributeName="fill" from="red" to="blue"/><animateTransform attributeName="transform" type="rotate"/><set attributeName="onclick" to="x"/><text>a&nbsp;b</text></svg>',
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><defs><linearGradient id="g"><stop stop-color="red"/></linearGradient></defs><rect fill="url(#g)" filter="url(\'http://x\')" onload="x"/></svg>',
].map((source, n) => ({
  group: 'embedded',
  name: `embedded-${n}`,
  source,
  path: 'index.html',
  resources: { 'a.css': 'a{background:url(//x.test)}@import "y";</style><script>', 'icon.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>', 'other.html': '<p>x</p>' },
  images: { 'assets/a.png': 'data:image/png;base64,AA==' },
}));


/**
 * The differential of WO-1358: the product's TypeScript (parse5) against the Rust prototype, over the repo's
 * own screens, variations of them and random markup.
 *
 *   ./prepare.sh && cargo build --release -j 2
 *   npx tsx --conditions=@prdm/source tests/html-proof/diff.ts [soup=4000] [mutants=1500] [seed=1]
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { type DefaultTreeAdapterTypes } from 'parse5';
import { assignElementIds, indexElements } from '../../packages/server/src/design/element-ids.js';
import { DesignTooComplexError, parseDesignHtml } from '../../packages/server/src/design/parse.js';
import { applySourcePatch, SourcePatchError } from '../../packages/server/src/design/source-patches.js';
import { HTML_ELEMENTS, sanitizeDesignHtml, sanitizeSvg, SVG_ELEMENTS } from '../../packages/server/src/design/sanitize.js';

const HERE = import.meta.dirname;
const ROOT = resolve(HERE, '../..');
const BINARY = join(HERE, 'target/release/html-proof');
const [SOUP = 4000, MUTANTS = 1500, SEED = 1] = process.argv.slice(2).map(Number);

interface Case {
  group: string;
  name: string;
  source: string;
  previous?: string;
  path: string;
  resources: Record<string, string>;
  images: Record<string, string>;
}

// --- corpus ---

function walk(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === 'node_modules' || entry.name === 'dist') return [];
    const path = join(directory, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
}

function realCases(): Case[] {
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

let state = SEED >>> 0 || 1;
const random = (below: number): number => {
  state ^= state << 13;
  state >>>= 0;
  state ^= state >>> 17;
  state ^= state << 5;
  state >>>= 0;
  return state % below;
};
const pick = <T>(list: readonly T[]): T => list[random(list.length)]!;

const TAGS = 'html head body div p span a b i u em strong font nobr s table tbody thead tr td th caption colgroup col ul ol li dl dt dd h1 h2 h6 form input button select option optgroup textarea pre listing br hr img image wbr svg g path foreignObject foreignobject desc title math mi annotation-xml mtext template style script noscript iframe xmp noembed plaintext meta link base frameset frame marquee object applet section article aside footer header nav main address details summary dialog ruby rt rp menu center keygen search picture source animate set use animateMotion mpath linearGradient sarcasm'.split(' ');
const ATTRS = ['id', 'class', 'data-cn-id', 'style', 'href', 'src', 'alt', 'title', 'onclick', 'onerror', 'viewbox', 'viewBox', 'xlink:href', 'xmlns', 'xmlns:xlink', 'xml:lang', 'encoding', 'type', 'name', 'content', 'charset', 'rel', 'attributeName', 'values', 'to', 'fill', 'data-x', 'aria-label', 'formaction', 'srcdoc', 'data-cn-href', 'color', 'face', 'shadowrootmode', 'ID', 'a"b', '=x', 'é'];
const VALUES = ['', 'a', 'cn-1', 'x y', '#f', 'javascript:alert(1)', 'https://x.test/a', 'a.css', 'other.html', '../x', 'data:image/png;base64,AA==', 'url(http://x.test/)', "u\\72l('//x')", '@import "x";', 'image-set("x" 1x)', 'color: red; background: url(#a)', '&amp;', '&lt;script&gt;', '&nbsp;', '&#x41;', '&notin', '"', "'", '<', '>', '\u00a0', '😀', 'ñ', 'text/html', 'stylesheet', 'viewport', 'transform', 'href', 'fill'];
const TEXTS = ['a', 'hola mundo', ' ', '\n', '\n\n  ', '\t', '\r\n', '\r', '\u0000', '&amp;', '&', '&lt', '&#32;', '&#10;', '&#0;', '&notit;', '<', '</', '<!', '>', '😀', 'ñandú', '\u00a0', '\ufeff', '{color:red}', 'url("x")', '/*', '*/'];

function startTag(): string {
  const attrs = Array.from({ length: random(4) }, () => {
    const name = pick(ATTRS);
    if (random(5) === 0) return name;
    const value = pick(VALUES);
    const quote = pick(['"', "'", '']);
    return `${name}=${quote}${quote === '' ? value.replace(/[\s>]/g, '') || 'v' : value.split(quote).join('')}${quote}`;
  });
  return `<${pick(TAGS)}${attrs.map((attr) => ` ${attr}`).join('')}${random(12) === 0 ? '/' : ''}>`;
}

const piece = (): string => {
  const kind = random(20);
  if (kind < 8) return startTag();
  if (kind < 13) return `</${pick(TAGS)}>`;
  if (kind < 18) return pick(TEXTS);
  return pick(['<!-- c -->', '<!DOCTYPE html>', '<![CDATA[x<y]]>', '<?x?>', '<!x>', '</>', '<', '<div', '<!--', '</br>', '</p>']);
};

const soupCase = (at: number): Case => ({
  group: 'soup',
  name: `soup-${at}`,
  source: (random(3) === 0 ? '<!DOCTYPE html><html><head></head><body>' : '') + Array.from({ length: 1 + random(30) }, piece).join(''),
  path: 'index.html',
  resources: { 'a.css': 'a{background:url(//x.test)}', 'other.html': '<p>x</p>' },
  images: { 'assets/a.png': 'data:image/png;base64,AA==' },
});

function mutate(source: string): string {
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

// --- the Node side ---

type Node = DefaultTreeAdapterTypes.ChildNode;
const byName = ([a]: readonly [string, unknown], [b]: readonly [string, unknown]) => (a < b ? -1 : a > b ? 1 : 0);

function dump(source: string): unknown[] | null {
  let document: DefaultTreeAdapterTypes.Document;
  try {
    document = parseDesignHtml(source, { sourceCodeLocationInfo: true });
  } catch (error: unknown) {
    if (error instanceof DesignTooComplexError) return null;
    throw error;
  }
  const out: unknown[] = [];
  const visit = (node: Node, depth: number): void => {
    if ('tagName' in node) {
      const l = node.sourceCodeLocation;
      const attrs = node.attrs.map((a) => [a.prefix || null, a.name, a.value]);
      const location = l
        ? [
            [l.startTag!.startOffset, l.startTag!.endOffset],
            l.endTag ? [l.endTag.startOffset, l.endTag.endOffset] : null,
            l.endOffset,
            Object.entries(l.attrs ?? {})
              .map(([name, at]) => [name, [at.startOffset, at.endOffset]] as const)
              .sort(byName),
          ]
        : null;
      out.push([depth, node.namespaceURI, node.tagName, attrs, location]);
      for (const child of node.childNodes) visit(child, depth + 1);
    } else if ('value' in node) {
      const l = node.sourceCodeLocation;
      out.push([depth, '#text', node.value, l ? [l.startOffset, l.endOffset] : null]);
    }
  };
  for (const node of document.childNodes) visit(node, 1);
  return out;
}

const counter = () => {
  let n = 0;
  return () => `cn-${(++n).toString(16).padStart(12, '0')}`;
};

function ids(source: string, previous?: string): { html: string; lost: string[] } | null {
  try {
    return assignElementIds(source, { previous, createId: counter() });
  } catch (error: unknown) {
    if (error instanceof DesignTooComplexError) return null;
    throw error;
  }
}

const INNER = ['<span style="color: red">a</span>', '<img src="assets/a.png" alt="x">', '<img src=x onerror=alert(1)>', '<a href="javascript:alert(1)">x</a>', '<a href="b.html">x</a>', '<svg viewBox="0 0 1 1"><path d="M0" fill="url(#a)"/></svg>', '<svg><path fill="url(//x.test)"/></svg>', '<script>x</script>', '<iframe src=x></iframe>', '<!-- c -->', '<p style="a: url(x)">y</p>', '<b data-cn-id="cn-000000000002">z</b>', '<form action=x></form>', 'texto &amp; más', '<br>'];
/** What a model could send: mostly one element, of the allowed kind or not. */
function replacementHtml(id: string): string {
  if (random(4) === 0) return Array.from({ length: 1 + random(5) }, piece).join('');
  const tag = pick(['div', 'p', 'section', 'ul', 'li', 'td', 'a', 'svg', 'g', 'button', 'style', 'body', 'object']);
  const attribute = random(3) === 0 ? ` ${pick(ATTRS)}="${pick(VALUES).replace(/"/g, '')}"` : pick(['', ' class="x"', ` data-cn-id="${id}"`, ' data-cn-id="cn-ajeno"']);
  return `<${tag}${attribute}>${Array.from({ length: random(3) }, () => pick(INNER)).join('')}</${tag}>`;
}

interface PatchCase {
  source: string;
  patch: Record<string, unknown>;
}

function patchesFor(source: string): PatchCase[] {
  let elements: ReturnType<typeof indexElements>;
  try {
    elements = indexElements(source);
  } catch {
    return [];
  }
  const all = elements.flatMap((element) => element.id ?? []);
  if (all.length === 0) return [];
  return Array.from({ length: Math.min(12, all.length * 3) }, (_, n) => {
    const id = pick(all);
    const kinds: Record<string, unknown>[] = [
      { kind: 'set-text', id, value: pick(['nuevo', ' a <b> & "c" ', '\nlinea', '', 'ñ😀\u00a0']) },
      { kind: 'set-style', id, styles: { color: pick(['red', '']), [pick(['--x', 'margin', 'font-family'])]: pick(['1px', '"A B"', '']) } },
      { kind: 'set-attributes', id, attributes: { [pick(['title', 'class', 'data-y', 'fill'])]: pick(['a"<b>', 'url(#x)', null]) } },
      { kind: 'remove', id },
      { kind: 'move', id, targetId: pick(all), position: pick(['before', 'after', 'inside']) },
      { kind: 'replace-element', id, html: replacementHtml(id) },
    ];
    return { source, patch: kinds[n % kinds.length]! };
  });
}

/** The ids a replacement makes are random on one side and numbered on the other: each new one reads the same. */
const newIds = (source: string, html: string): string => html.replace(/cn-[0-9a-f]{12}/g, (id) => (source.includes(id) ? id : 'cn-new'));

function patched({ source, patch }: PatchCase): { html: string } | { code: string } {
  try {
    return { html: newIds(source, applySourcePatch(source, patch as never)) };
  } catch (error: unknown) {
    if (error instanceof SourcePatchError) return { code: error.code };
    // The product lets these through as a 500: recorded, never equal to anything.
    return { code: `crash ${(error as Error).constructor.name}` };
  }
}

/** What the served page may hold, checked by reading it the way a browser would: with parse5. */
function violations(html: string): string[] {
  const found: string[] = [];
  const css = (value: string) => {
    for (const [, target] of value.matchAll(/url\(\s*["']?([^"')]*)/gi)) if (target && !/^(#|data:(image|font)\/)/i.test(target)) found.push(`url ${target.slice(0, 40)}`);
    if (/@import\b|image-set\(/i.test(value)) found.push('css fetch');
  };
  const visit = (node: Node): void => {
    if (node.nodeName === '#comment') found.push('comment');
    if (!('tagName' in node)) return;
    const svg = node.namespaceURI === 'http://www.w3.org/2000/svg';
    const known = svg ? SVG_ELEMENTS.has(node.tagName) : node.namespaceURI === 'http://www.w3.org/1999/xhtml' && (HTML_ELEMENTS.has(node.tagName) || node.tagName === 'meta');
    if (!known) found.push(`element ${node.namespaceURI.slice(-6)} ${node.tagName}`);
    for (const { name, value, prefix } of node.attrs) {
      // A namespace declaration names a namespace; nothing reads it as CSS or loads it.
      if (prefix === 'xmlns') continue;
      if (/^on/i.test(name) || /^(srcdoc|srcset|action|formaction|http-equiv|ping|background)$/.test(name)) found.push(`attribute ${name}`);
      if (name === 'href' && !/^#/.test(value.trim())) found.push(`href ${value.slice(0, 40)}`);
      if (name === 'src' && !/^data:(image|font)\//i.test(value)) found.push(`src ${value.slice(0, 40)}`);
      if (name === 'style' || (svg && !name.startsWith('data-'))) css(value);
    }
    if (node.tagName === 'style') css(node.childNodes.map((child) => ('value' in child ? child.value : '')).join(''));
    node.childNodes.forEach(visit);
  };
  parseDesignHtml(html).childNodes.forEach((node) => visit(node as Node));
  return found;
}

// --- compare ---

interface Answer {
  panic?: boolean;
  tree: unknown[] | null;
  ids: { html: string; lost: string[] } | null;
  sanitized: string;
  svg: string | null;
  patches: ({ html: string } | { code: string })[];
  fragment: string | null;
  micros: number;
}

function ask(requests: unknown[]): Answer[] {
  const run = spawnSync(BINARY, { input: requests.map((request) => JSON.stringify(request)).join('\n') + '\n', maxBuffer: 1 << 30, encoding: 'utf8' });
  if (run.status !== 0) throw new Error(`rust exited with ${run.status ?? run.signal}: ${run.stderr.slice(0, 2000)}`);
  return run.stdout.trim().split('\n').map((line) => JSON.parse(line) as Answer);
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const CHECKS = ['tree', 'ids', 'patches', 'sanitized', 'svg'] as const;
type Check = (typeof CHECKS)[number];

interface Tally {
  cases: number;
  patches: number;
  refusedByRustOnly: number;
  differ: Record<Check, number>;
  unsafeRust: number;
  unsafeNode: number;
  rustMicros: number;
}

const tallies = new Map<string, Tally>();
const examples = new Map<string, Case[]>();
const patchExamples: unknown[] = [];
/** By kind: how many both sides applied, both refused, only Node applied, only Rust applied, and applied differently. */
const outcomes: Record<string, Record<'applied' | 'refused' | 'rustStricter' | 'rustLooser' | 'otherBytes', number>> = {};

function compare(batch: Case[]): void {
  const expected = batch.map((c) => {
    const assigned = ids(c.source, c.previous);
    const patches = assigned ? patchesFor(assigned.html) : [];
    return {
      tree: dump(c.source),
      ids: assigned,
      patches: patches.map(patched),
      asked: patches,
      sanitized: sanitizeDesignHtml(c.source, c.path, new Map(Object.entries(c.resources)), new Map(Object.entries(c.images))),
      svg: sanitizeSvg(c.source),
    };
  });
  const answers = ask(batch.map((c, at) => ({ ...c, patches: expected[at]!.asked })));
  batch.forEach((c, at) => {
    const node = expected[at]!;
    const rust = answers[at]!;
    const tally = tallies.get(c.group) ?? { cases: 0, patches: 0, refusedByRustOnly: 0, differ: { tree: 0, ids: 0, patches: 0, sanitized: 0, svg: 0 }, unsafeRust: 0, unsafeNode: 0, rustMicros: 0 };
    tallies.set(c.group, tally);
    tally.cases += 1;
    tally.patches += node.asked.length;
    tally.rustMicros += rust.micros;
    const note = (kind: string) => {
      const list = examples.get(kind) ?? [];
      examples.set(kind, list);
      list.push(c);
    };
    if (rust.panic) return note('panic');
    if (rust.tree === null && node.tree !== null) {
      tally.refusedByRustOnly += 1;
      return note('refused');
    }
    rust.patches = rust.patches.map((p, i) => ('html' in p ? { html: newIds(node.asked[i]!.source, p.html) } : p));
    node.patches.forEach((mine, i) => {
      const theirs = rust.patches[i]!;
      const row = (outcomes[String(node.asked[i]!.patch.kind)] ??= { applied: 0, refused: 0, rustStricter: 0, rustLooser: 0, otherBytes: 0 });
      if ('html' in mine) row['html' in theirs ? (mine.html === theirs.html ? 'applied' : 'otherBytes') : 'rustStricter'] += 1;
      else row['html' in theirs ? 'rustLooser' : 'refused'] += 1;
    });
    for (const check of CHECKS) {
      if (same(node[check], rust[check])) continue;
      tally.differ[check] += 1;
      note(check);
      if (check === 'patches') {
        const n = node.patches.findIndex((p, i) => !same(p, rust.patches[i]));
        patchExamples.push({ name: c.name, ...node.asked[n], node: node.patches[n], rust: rust.patches[n] });
      }
    }
    if (violations(rust.sanitized).length > 0) {
      tally.unsafeRust += 1;
      note('unsafeRust');
    }
    if (violations(node.sanitized).length > 0) {
      tally.unsafeNode += 1;
      note('unsafeNode');
    }
  });
}

/** Smallest source for which `bad` still holds. */
function shrink(source: string, bad: (s: string) => boolean): string {
  let best = source;
  for (let size = Math.floor(best.length / 2); size >= 1; size = Math.floor(size / 2)) {
    for (let at = 0; at < best.length; ) {
      const candidate = (best.slice(0, at) + best.slice(at + size)).replace(/\p{Surrogate}/gu, '?');
      if (candidate.length < best.length && bad(candidate)) best = candidate;
      else at += size;
    }
  }
  return best;
}

/** What the repo's screens do not do: other files embedded, links between screens and uploaded drawings. */
const embedded: Case[] = [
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

const real = realCases();
const variants: Case[] = real.flatMap((c) => [
  { ...c, group: 'repo-crlf', name: `${c.name} (crlf)`, source: c.source.replace(/\r?\n/g, '\r\n') },
  // The screen written anew over itself with its ids: what carry-over is for.
  { ...c, group: 'repo-rewrite', name: `${c.name} (rewrite)`, previous: ids(c.source)?.html, source: mutate(c.source) },
]);
const inSlices = (cases: Case[], size: number) => {
  for (let at = 0; at < cases.length; at += size) compare(cases.slice(at, at + size));
};
compare(embedded);
inSlices(real, 10);
inSlices(variants, 10);
const mutants = Array.from({ length: MUTANTS }, (_, at): Case => {
  const base = pick(real.filter((c) => c.source.length < 40_000));
  return { ...base, group: 'mutant', name: `${base.name} #${at}`, previous: ids(base.source)?.html, source: mutate(base.source) };
});
inSlices(mutants, 20);
for (let at = 0; at < SOUP; at += 500) compare(Array.from({ length: Math.min(500, SOUP - at) }, (_, n) => soupCase(at + n)));

console.table(
  Object.fromEntries(
    [...tallies].map(([group, { cases, patches, refusedByRustOnly, unsafeRust, unsafeNode, differ, rustMicros }]) => [
      group,
      { cases, patches, refusedByRustOnly, unsafeRust, unsafeNode, 'differ tree': differ.tree, 'differ ids': differ.ids, 'differ patches*': differ.patches, 'differ sanitized': differ.sanitized, 'differ svg': differ.svg, rustMs: Math.round(rustMicros / 1000) },
    ]),
  ),
);
console.log('* cases with at least one patch that differs');
console.table(outcomes);
const report: Record<string, unknown> = { patchExamples: patchExamples.slice(0, 20) };
for (const [kind, cases] of examples) {
  const smallest = [...cases].sort((a, b) => a.source.length - b.source.length)[0]!;
  const bad = (source: string): boolean => {
    const c = { ...smallest, source };
    const [rust] = ask([{ ...c, patches: [] }]);
    if (kind === 'panic') return rust!.panic === true;
    if (rust!.panic) return false;
    if (kind === 'tree') return !same(dump(source), rust!.tree);
    if (kind === 'ids') return !same(ids(source, c.previous), rust!.ids);
    if (kind === 'sanitized') return !same(sanitizeDesignHtml(source, c.path, new Map(Object.entries(c.resources)), new Map(Object.entries(c.images))), rust!.sanitized);
    if (kind === 'svg') return !same(sanitizeSvg(source), rust!.svg);
    if (kind === 'unsafeRust') return violations(rust!.sanitized).length > 0;
    return false;
  };
  const shrunk = ['patches', 'refused', 'unsafeNode'].includes(kind) || smallest.source.length > 20_000 ? smallest.source : shrink(smallest.source, bad);
  const node = sanitizeDesignHtml(shrunk, smallest.path);
  writeFileSync(join(HERE, `target/example-${kind}.html`), shrunk);
  report[kind] = { count: cases.length, names: cases.slice(0, 5).map((c) => c.name), smallest: shrunk.slice(0, 1500), node: node.slice(0, 600), rust: ask([{ ...smallest, source: shrunk, patches: [] }])[0]!.sanitized.slice(0, 600) };
}
writeFileSync(join(HERE, 'target/diff-report.json'), JSON.stringify(report, null, 2));
console.log(`examples: ${[...examples].map(([k, v]) => `${k}=${v.length}`).join(' ') || 'none'}`);

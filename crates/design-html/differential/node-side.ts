/**
 * What the product's TypeScript answers to the cases of the differential, in the shape the Rust harness writes.
 */
import { type DefaultTreeAdapterTypes } from 'parse5';
import { isTokenValue } from '../../../packages/contracts/src/design-token-grammar.js';
import { createAnchorReader } from '../../../packages/server/src/design/comment-anchors.js';
import { checkContrast } from '../../../packages/server/src/design/contrast.js';
import { validateDesign } from '../../../packages/server/src/design/validate.js';
import { checkDeck, readDeck, withoutNotes } from '../../../packages/server/src/design/deck.js';
import { cssReaching } from '../../../packages/server/src/design/element-css.js';
import { assignElementIds, indexElements } from '../../../packages/server/src/design/element-ids.js';
import { colorsIn, lintDesign, renderFindingsForModel } from '../../../packages/server/src/design/lint.js';
import { DesignTooComplexError, parseDesignHtml } from '../../../packages/server/src/design/parse.js';
import { embeddedReferences, sanitizeDesignHtml, sanitizeSvg } from '../../../packages/server/src/design/sanitize.js';
import { applyDeckOperation } from '../../../packages/server/src/design/slide-operations.js';
import { applySourcePatch, locateElement, SourcePatchError } from '../../../packages/server/src/design/source-patches.js';
import { DesignVariableError, listDesignVariables, replaceDesignVariables } from '../../../packages/server/src/design/tokens.js';
import { ATTRS, pick, piece, random, VALUES, type Case } from './corpus.js';

type Node = DefaultTreeAdapterTypes.ChildNode;

const byName = ([a]: readonly [string, unknown], [b]: readonly [string, unknown]) => (a < b ? -1 : a > b ? 1 : 0);

function orNull<T>(run: () => T): T | null {
  try {
    return run();
  } catch (error: unknown) {
    if (error instanceof DesignTooComplexError) return null;
    throw error;
  }
}

/** A refusal is compared by its code and message; anything else is the product crashing, equal to nothing. */
function outcome<T extends object>(run: () => T): T | { code: string; message: string } {
  try {
    return run();
  } catch (error: unknown) {
    if (error instanceof SourcePatchError || error instanceof DesignVariableError) return { code: error.code, message: error.message };
    return { code: `crash ${(error as Error).constructor.name}`, message: (error as Error).message };
  }
}

export function dump(source: string): unknown[] | null {
  const document = orNull(() => parseDesignHtml(source, { sourceCodeLocationInfo: true }));
  if (document === null) return null;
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

export const ids = (source: string, previous?: string) => orNull(() => assignElementIds(source, { previous, createId: counter() }));

const INNER = ['<span style="color: red">a</span>', '<img src="assets/a.png" alt="x">', '<img src=x onerror=alert(1)>', '<a href="javascript:alert(1)">x</a>', '<a href="b.html">x</a>', '<svg viewBox="0 0 1 1"><path d="M0" fill="url(#a)"/></svg>', '<svg><path fill="url(//x.test)"/></svg>', '<svg><path fill="url(\u0085#a)"/></svg>', '<script>x</script>', '<iframe src=x></iframe>', '<!-- c -->', '<p style="a: url(x)">y</p>', '<b data-cn-id="cn-000000000002">z</b>', '<form action=x></form>', 'texto &amp; más', '<br>'];
/** What a model could send: mostly one element, of the allowed kind or not. */
function replacementHtml(id: string): string {
  if (random(4) === 0) return Array.from({ length: 1 + random(5) }, piece).join('');
  const tag = pick(['div', 'p', 'section', 'ul', 'li', 'td', 'a', 'svg', 'g', 'button', 'style', 'body', 'object']);
  const attribute = random(3) === 0 ? ` ${pick(ATTRS)}="${pick(VALUES).replace(/"/g, '')}"` : pick(['', ' class="x"', ` data-cn-id="${id}"`, ' data-cn-id="cn-ajeno"']);
  return `<${tag}${attribute}>${Array.from({ length: random(3) }, () => pick(INNER)).join('')}</${tag}>`;
}

const URLS = ['#a', 'b.html', '../x', '//x.test', 'javascript:alert(1)', '', 'a b', 'data:image/png;base64,AA==', 'data:text/html,x', 'ñ.png', 'a"b<c'];
const textRun = () => ({
  text: pick(['hola', ' a <b> & "c" ', '\nlinea\r\notra\r', 'ñ😀\u00a0']),
  ...(random(3) === 0 ? { bold: true } : {}),
  ...(random(3) === 0 ? { italic: true } : {}),
  ...(random(4) === 0 ? { underline: true } : {}),
  ...(random(4) === 0 ? { color: pick(['red', '#123', 'var(--a)', 'url(x)', 'a;b', '"x"']) } : {}),
  ...(random(4) === 0 ? { href: pick(['#a', '#a', 'b.html', 'javascript:x']) } : {}),
});

export interface PatchCase {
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
  const of = (tags: string[]) => {
    const found = elements.filter((element) => tags.includes(element.tag)).flatMap((element) => element.id ?? []);
    return found.length > 0 && random(8) > 0 ? pick(found) : pick(all);
  };
  return Array.from({ length: Math.min(20, all.length * 4) }, (_, n) => {
    const id = pick(all);
    const kinds: (() => Record<string, unknown>)[] = [
      () => ({ kind: 'set-text', id, value: pick(['nuevo', ' a <b> & "c" ', '\nlinea', '', 'ñ😀\u00a0']) }),
      () => ({ kind: 'set-style', id, styles: { color: pick(['red', '']), [pick(['--x', 'margin', 'font-family', 'Color'])]: pick(['1px', '"A B"', '', 'url(x)']) } }),
      () => ({ kind: 'set-attributes', id, attributes: { [pick(['title', 'class', 'data-y', 'fill', 'onclick', 'style'])]: pick(['a"<b>', 'url(#x)', 'url(\u0085#x)', 'a\\62', null]) } }),
      () => ({ kind: 'remove', id }),
      () => ({ kind: 'move', id, targetId: pick(all), position: pick(['before', 'after', 'inside']) }),
      () => ({ kind: 'replace-element', id, html: replacementHtml(id) }),
      () => ({ kind: 'set-link', id: of(['a']), href: pick(URLS), ...(random(2) === 0 ? { text: pick(['x', 'nuevo']) } : {}) }),
      () => ({ kind: 'set-image', id: of(['img']), src: pick(URLS), alt: pick(['', 'una "foto"']) }),
      () => ({ kind: 'set-rich-text', id: of(['p', 'h1', 'h2', 'li', 'a', 'span', 'div', 'button', 'td']), runs: Array.from({ length: 1 + random(3) }, textRun) }),
      () => ({ kind: 'set-block', id: of(['p', 'h1', 'h2', 'h3', 'ul', 'ol']), block: pick(['p', 'h1', 'h2', 'ul', 'ol']) }),
    ];
    return { source, patch: kinds[n % kinds.length]!() };
  });
}

/** The ids a replacement makes are random on one side and numbered on the other: each new one reads the same. */
export const newIds = (source: string, html: string): string => html.replace(/cn-[0-9a-f]{12}/g, (id) => (source.includes(id) ? id : 'cn-new'));

const patched = ({ source, patch }: PatchCase) => outcome(() => ({ html: newIds(source, applySourcePatch(source, patch as never)) }));

function deckAnswer(source: string, operations: Record<string, unknown>[]) {
  return {
    read: orNull(() => readDeck(source)),
    check: orNull(() => checkDeck(source)),
    withoutNotes: orNull(() => withoutNotes(source)),
    operations: operations.map((operation) => outcome(() => applyDeckOperation(source, operation as never))),
  };
}

function operationsFor(source: string): Record<string, unknown>[] {
  const slides = orNull(() => readDeck(source)) ?? [];
  if (slides.length === 0) return [];
  const slideId = () => pick(slides).id;
  return [
    { kind: 'move', slideId: slideId(), to: 1 + random(slides.length + 1) },
    { kind: 'duplicate', slideId: slideId() },
    { kind: 'delete', slideId: slideId() },
  ];
}

/** What a screen is asked, and what Node answers. */
export function screenCase(c: Case) {
  const assigned = ids(c.source, c.previous);
  const patches = assigned ? patchesFor(assigned.html) : [];
  const known = assigned ? [...assigned.html.matchAll(/data-cn-id="([\w-]+)"/g)].map((match) => match[1]!) : [];
  const locate = known.length > 0 ? pick(known) : null;
  const operations = operationsFor(c.source);
  const anchored = assigned?.html ?? c.source;
  const slides = orNull(() => readDeck(anchored)) ?? [];
  const anchors = [{}, ...known.slice(0, 5).map((elementId) => ({ elementId })), ...slides.slice(0, 3).map((slide) => ({ slideId: slide.id })), { elementId: 'cn-none' }];
  const reader = createAnchorReader(anchored);
  return {
    request: { ...c, patches, locate, operations, anchored, anchors },
    patches,
    expected: {
      tree: dump(c.source),
      ids: assigned,
      patches: patches.map(patched),
      sanitized: sanitizeDesignHtml(c.source, c.path, new Map(Object.entries(c.resources)), new Map(Object.entries(c.images))),
      svg: sanitizeSvg(c.source),
      embedded: [...embeddedReferences(c.source, c.path)],
      locate: locate === null ? null : outcome(() => ({ html: locateElement(assigned!.html, locate).html })),
      deck: deckAnswer(c.source, operations),
      anchors: anchors.map((anchor) => reader.snapshot({ type: 'point', x: 0, y: 0, ...anchor })),
    },
  };
}

export interface DesignCase {
  files: { path: string; content: string }[];
  changes: { name: string; value: string }[];
  allowed: string[];
  values: string[];
  subjects: { tags: string[]; classes: string[]; ids: string[] };
}

export function designExpected({ files, changes, allowed, values, subjects }: DesignCase) {
  const findings = lintDesign(files, { allowedColors: allowed });
  return {
    listed: listDesignVariables(files),
    replaced: changes.length === 0 ? null : outcome(() => replaceDesignVariables(files, changes)),
    lint: findings,
    validated: validateDesign(files, { max: Number.POSITIVE_INFINITY }),
    contrast: checkContrast(files),
    tokenValues: values.map((value) => (['color', 'typography', 'spacing', 'radius', 'shadow'] as const).map((kind) => isTokenValue(kind, value))),
    rendered: renderFindingsForModel(findings),
    colors: files.map((file) => colorsIn(file.content)),
    reaching: cssReaching(
      files.map((file) => file.content),
      { tags: new Set(subjects.tags), classes: new Set(subjects.classes), ids: new Set(subjects.ids) },
    ),
  };
}

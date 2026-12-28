/**
 * The CSS of a screen that reaches one element (SDD-161, WO-1147): the rules whose selector can match it, what
 * holds it or what it holds, and the ones that hold for the whole screen. The stylesheets are content of the
 * design, up to 1 MB of it: every scan here goes forward once.
 */

/** What a selector can name of the elements looked at. */
export interface CssSubjects {
  tags: ReadonlySet<string>;
  classes: ReadonlySet<string>;
  ids: ReadonlySet<string>;
}

/** `@media`, `@supports`, `@container` and `@layer` hold rules; deeper than this they are left out. */
const MAX_NESTING = 4;
const GROUPING = /^@(media|supports|container|layer)\b/i;
const ALWAYS = /^(\*|:root|html)(?![\w-])/i;

function withoutComments(css: string): string {
  let result = '';
  let copied = 0;
  for (let start = css.indexOf('/*'); start !== -1; start = css.indexOf('/*', copied)) {
    result += `${css.slice(copied, start)} `;
    const end = css.indexOf('*/', start + 2);
    copied = end === -1 ? css.length : end + 2;
  }
  return result + css.slice(copied);
}

/** Where the next of `stops` is, outside of strings; the length when there is none. */
function next(css: string, from: number, stops: string): number {
  let quote = '';
  for (let at = from; at < css.length; at += 1) {
    const character = css[at]!;
    if (quote) {
      if (character === '\\') at += 1;
      else if (character === quote) quote = '';
    } else if (character === '"' || character === "'") quote = character;
    else if (stops.includes(character)) return at;
  }
  return css.length;
}

/** The blocks of a stylesheet: what is before each `{` and what is inside it. Statements are skipped. */
function blocks(css: string): { prelude: string; body: string }[] {
  const found: { prelude: string; body: string }[] = [];
  let at = 0;
  while (at < css.length) {
    const open = next(css, at, '{;}');
    if (css[open] !== '{') {
      at = open + 1;
      continue;
    }
    let depth = 1;
    let end = open;
    while (depth > 0 && end < css.length) {
      end = next(css, end + 1, '{}');
      depth += css[end] === '{' ? 1 : -1;
    }
    found.push({ prelude: css.slice(at, open).trim(), body: css.slice(open + 1, end) });
    at = end + 1;
  }
  return found;
}

/** Whether the last part of one selector can be one of the subjects. */
function reaches(selector: string, { tags, classes, ids }: CssSubjects): boolean {
  const compound = selector.trim().split(/[\s>+~]+/).at(-1) ?? '';
  if (ALWAYS.test(compound)) return true;
  const bare = compound.replace(/\[[^\][]*\]|::?[\w-]+(\([^()]*\))?/g, '');
  const tag = /^[a-z][a-z0-9-]*/i.exec(bare)?.[0]?.toLowerCase();
  if (tag && !tags.has(tag)) return false;
  return [...bare.matchAll(/([.#])([\w-]+)/g)].every(([, kind, name]) => (kind === '.' ? classes : ids).has(name!));
}

function rulesThatReach(css: string, subjects: CssSubjects, depth: number): string[] {
  return blocks(css).flatMap(({ prelude, body }) => {
    if (prelude.startsWith('@')) {
      const inner = GROUPING.test(prelude) && depth < MAX_NESTING ? rulesThatReach(body, subjects, depth + 1) : [];
      return inner.length > 0 ? [`${prelude} {\n${inner.join('\n')}\n}`] : [];
    }
    return prelude.split(',').some((selector) => reaches(selector, subjects)) ? [`${prelude} {${body}}`] : [];
  });
}

export function cssReaching(sheets: readonly string[], subjects: CssSubjects): string {
  return sheets.flatMap((sheet) => rulesThatReach(withoutComments(sheet), subjects, 0)).join('\n');
}

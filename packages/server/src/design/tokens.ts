/**
 * The shared styles of a design (SDD-162, WO-1161): the CSS custom properties declared in its stylesheets
 * and in the `<style>` blocks of its screens. Replacing one rewrites the value of its declarations and not a
 * byte besides. The design's CSS is untrusted and large, so it is read in one pass, with no backtracking.
 */
import { designVariableNameSchema, DESIGN_VARIABLE_VALUE_MAX_LENGTH, type DesignVariableChange } from '@prdm/contracts';
import type { DefaultTreeAdapterTypes } from 'parse5';
import { DesignTooComplexError, parseDesignHtml } from './parse.js';
import { resolveDesignReference } from './sanitize.js';

export interface DesignSourceFile {
  path: string;
  content: string;
}

export interface DesignVariable {
  name: string;
  /** Distinct, in the order they are written; at most {@link MAX_VALUES}. */
  values: string[];
  screens: string[];
}

export interface DesignVariableReplacement {
  /** Only the files that changed. */
  files: DesignSourceFile[];
  variables: { name: string; value: string; previous: string[] }[];
  /** Where a previous value is written out instead of through a variable. */
  literals: { value: string; count: number }[];
  screens: string[];
}

export class DesignVariableError extends Error {
  constructor(
    public readonly code: 'unknown_variable' | 'invalid_value',
    message: string,
  ) {
    super(message);
    this.name = 'DesignVariableError';
  }
}

const MAX_VALUES = 10;
const MAX_LISTED = 100;
/** Each one is searched for through the whole design. */
const MAX_LITERALS = 40;

interface Declaration {
  name: string;
  /** Where the value is, without the space, comments and `!important` around it. */
  start: number;
  end: number;
}

interface Run {
  /** The `;`, `{` or `}` that ended it, or the length of the source. */
  end: number;
  start: number;
  stop: number;
  /** A string, comment or bracket that never closes: what is written after it would be swallowed. */
  open: boolean;
}

const NAME_CHARACTER = /[A-Za-z0-9_\-\u0080-\uffff]/;
const SPACE = /[ \t\n\r\f]/;
const CLOSER: Record<string, string> = { '(': ')', '[': ']', '{': '}' };

function pastName(css: string, from: number): number {
  let at = from;
  while (at < css.length) {
    if (css[at] === '\\') at += 2;
    else if (NAME_CHARACTER.test(css[at]!)) at += 1;
    else break;
  }
  return Math.min(at, css.length);
}

/** Past the space, comments and HTML comment marks at `from`. */
function pastBlank(css: string, from: number): number {
  let at = from;
  for (;;) {
    if (at < css.length && SPACE.test(css[at]!)) at += 1;
    else if (css.startsWith('/*', at)) {
      const close = css.indexOf('*/', at + 2);
      at = close === -1 ? css.length : close + 2;
    } else if (css.startsWith('<!--', at)) at += 4;
    else if (css.startsWith('-->', at)) at += 3;
    else return at;
  }
}

/** Past the string that opens at `from`; `null` if the file ends inside it. A newline ends a broken one. */
function pastString(css: string, from: number): number | null {
  const quote = css[from]!;
  for (let at = from + 1; at < css.length; at += 1) {
    if (css[at] === '\\') at += css.startsWith('\r\n', at + 1) ? 2 : 1;
    else if (css[at] === quote) return at + 1;
    else if (css[at] === '\n' || css[at] === '\r' || css[at] === '\f') return at;
  }
  return null;
}

/** An unquoted `url(...)` is a single token, whatever it holds; `null` if the file ends inside it. */
function pastUrl(css: string, from: number): number | null {
  for (let at = from; at < css.length; at += 1) {
    if (css[at] === '\\') at += 1;
    else if (css[at] === ')') return at + 1;
  }
  return null;
}

/**
 * Reads from `from` to what ends a declaration or a rule's prelude. A custom property's value may hold `{}`
 * blocks; anywhere else a `{` opens the rule's block.
 */
function readRun(css: string, from: number, custom: boolean): Run {
  const closers: string[] = [];
  let start = -1;
  let stop = -1;
  let at = from;
  let open = false;
  /** Where the value would end if what follows the last `!` is `important`. */
  let bang: { at: number; stop: number; words: string[] } | null = null;
  const token = (to: number, word = '') => {
    if (start === -1) start = at;
    stop = to;
    bang?.words.push(word);
    at = to;
  };
  while (at < css.length) {
    const character = css[at]!;
    if (SPACE.test(character)) at += 1;
    else if (css.startsWith('/*', at)) {
      const close = css.indexOf('*/', at + 2);
      open ||= close === -1;
      at = close === -1 ? css.length : close + 2;
    } else if (character === '"' || character === "'") {
      const to = pastString(css, at);
      open ||= to === null;
      token(to ?? css.length);
    } else if (character === '\\' || NAME_CHARACTER.test(character)) {
      let to = pastName(css, at);
      const word = css.slice(at, to);
      if (css[to] === '(' && word.toLowerCase() === 'url') {
        let inside = to + 1;
        while (inside < css.length && SPACE.test(css[inside]!)) inside += 1;
        if (css[inside] !== '"' && css[inside] !== "'") {
          const end = pastUrl(css, inside);
          open ||= end === null;
          to = end ?? css.length;
        }
      }
      token(to, word);
    } else if (closers.length === 0 && (character === ';' || character === '}' || (character === '{' && !custom))) {
      break;
    } else {
      if (character in CLOSER) closers.push(CLOSER[character]!);
      else if (closers.at(-1) === character) closers.pop();
      if (character === '!' && closers.length === 0) {
        const before = stop;
        token(at + 1);
        bang = { at, stop: before, words: [] };
        // `token` has already moved past the `!`.
        bang.at -= 1;
      } else token(at + 1);
    }
  }
  if (bang && bang.words.length === 1 && bang.words[0]!.toLowerCase() === 'important') {
    // With no value before it, a new one goes right before the `!`.
    if (bang.stop === -1) start = bang.at;
    stop = bang.stop === -1 ? bang.at : bang.stop;
  }
  if (start === -1 || stop < start) start = stop = at;
  return { end: at, start, stop, open: open || closers.length > 0 };
}

/** Every declaration of a stylesheet. `depth` 1 reads the inside of a block, as a `style` attribute is. */
function declarations(css: string, depth = 0): Declaration[] {
  const found: Declaration[] = [];
  let at = 0;
  let blocks = depth;
  for (;;) {
    at = pastBlank(css, at);
    if (at >= css.length) return found;
    const character = css[at]!;
    if (character === ';' || character === '{' || character === '}') {
      blocks = character === '{' ? blocks + 1 : character === '}' ? Math.max(depth, blocks - 1) : blocks;
      at += 1;
      continue;
    }
    const nameEnd = pastName(css, at);
    const colon = pastBlank(css, nameEnd);
    const isDeclaration = blocks > 0 && nameEnd > at && css[colon] === ':';
    const name = css.slice(at, nameEnd);
    const custom = isDeclaration && name.startsWith('--');
    const run = readRun(css, isDeclaration ? colon + 1 : at, custom);
    if (css[run.end] === '{') blocks += 1;
    else if (isDeclaration && !run.open) found.push({ name, start: run.start, end: run.stop });
    at = css[run.end] === '{' || css[run.end] === ';' ? run.end + 1 : run.end;
  }
}

/** A piece of CSS inside a file: all of a stylesheet, or a `<style>` block of a screen. */
interface Sheet {
  offset: number;
  css: string;
}

interface ReadFile {
  file: DesignSourceFile;
  sheets: Sheet[];
  /** CSS written in attributes, which holds no variables but may repeat their values. */
  inline: string[];
  links: string[];
}

const HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';
const PAINT_ATTRIBUTES = new Set(['fill', 'stroke', 'stop-color', 'flood-color', 'color']);

function readScreen(file: DesignSourceFile): ReadFile {
  const read: ReadFile = { file, sheets: [], inline: [], links: [] };
  let document: DefaultTreeAdapterTypes.Document;
  try {
    document = parseDesignHtml(file.content, { sourceCodeLocationInfo: true });
  } catch (error: unknown) {
    // Such a screen is not shown either.
    if (error instanceof DesignTooComplexError) return read;
    throw error;
  }
  const pending: DefaultTreeAdapterTypes.ChildNode[] = [...document.childNodes].reverse();
  const seen = new Set<number>();
  const links = new Set<string>();
  for (let node = pending.pop(); node; node = pending.pop()) {
    if (!('tagName' in node)) continue;
    for (let index = node.childNodes.length - 1; index >= 0; index -= 1) pending.push(node.childNodes[index]!);
    const attribute = (name: string) => node.attrs.find((candidate) => candidate.name === name)?.value;
    const written = node.sourceCodeLocation?.startTag?.startOffset;
    if (written !== undefined && !seen.has(written)) {
      seen.add(written);
      const style = attribute('style');
      if (style) for (const found of declarations(style, 1)) read.inline.push(style.slice(found.start, found.end));
      for (const { name, value } of node.attrs) if (PAINT_ATTRIBUTES.has(name)) read.inline.push(value);
    }
    if (node.namespaceURI !== HTML_NAMESPACE) continue;
    if (node.tagName === 'link' && attribute('rel')?.trim().toLowerCase() === 'stylesheet') {
      const target = resolveDesignReference(file.path, attribute('href') ?? '');
      if (target?.endsWith('.css')) links.add(target);
    }
    const location = node.sourceCodeLocation;
    if (node.tagName !== 'style' || !location?.startTag) continue;
    const from = location.startTag.endOffset;
    read.sheets.push({ offset: from, css: file.content.slice(from, location.endTag?.startOffset ?? location.endOffset) });
  }
  read.links = [...links];
  return read;
}

function readFiles(files: readonly DesignSourceFile[]): ReadFile[] {
  return files.flatMap((file) => {
    if (file.path.endsWith('.html')) return [readScreen(file)];
    return file.path.endsWith('.css') ? [{ file, sheets: [{ offset: 0, css: file.content }], inline: [], links: [] }] : [];
  });
}

interface Found {
  /** Index into the files read. */
  file: number;
  name: string;
  start: number;
  end: number;
  value: string;
}

function findAll(read: readonly ReadFile[]): Found[] {
  return read.flatMap(({ file, sheets }, index) =>
    sheets.flatMap(({ offset, css }) =>
      declarations(css).map(({ name, start, end }) => ({ file: index, name, start: offset + start, end: offset + end, value: file.content.slice(offset + start, offset + end) })),
    ),
  );
}

const isVariable = (name: string): boolean => designVariableNameSchema.safeParse(name).success;

/** For what the files at some positions declare, the screens that show it. */
function screensOf(read: readonly ReadFile[]): (declaring: ReadonlySet<number>) => string[] {
  const showing = new Map<string, string[]>();
  for (const { file, links } of read) {
    if (!file.path.endsWith('.html')) continue;
    for (const path of [file.path, ...links]) {
      const screens = showing.get(path);
      if (screens) screens.push(file.path);
      else showing.set(path, [file.path]);
    }
  }
  return (declaring) => [...new Set([...declaring].flatMap((index) => showing.get(read[index]!.file.path) ?? []))].sort();
}

/** A stored value can be as long as its file. */
const shown = (value: string): string => (value.length > DESIGN_VARIABLE_VALUE_MAX_LENGTH ? `${value.slice(0, DESIGN_VARIABLE_VALUE_MAX_LENGTH)}…` : value);

function byName(found: readonly Found[]): Map<string, Found[]> {
  const grouped = new Map<string, Found[]>();
  for (const declaration of found) {
    if (!isVariable(declaration.name)) continue;
    const group = grouped.get(declaration.name);
    if (group) group.push(declaration);
    else grouped.set(declaration.name, [declaration]);
  }
  return grouped;
}

/** The first {@link MAX_LISTED} by name, and how many more there are. */
export function listDesignVariables(files: readonly DesignSourceFile[]): { variables: DesignVariable[]; omitted: number } {
  const read = readFiles(files);
  const screens = screensOf(read);
  const all = [...byName(findAll(read))].sort(([a], [b]) => (a < b ? -1 : 1));
  const variables = all.slice(0, MAX_LISTED).map(([name, found]) => ({
    name,
    values: [...new Set(found.map((declaration) => declaration.value))].slice(0, MAX_VALUES).map(shown),
    screens: screens(new Set(found.map((declaration) => declaration.file))),
  }));
  return { variables, omitted: all.length - variables.length };
}

const NAMED_COLORS = new Set(
  (
    'transparent currentcolor aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan ' +
    'darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet ' +
    'deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender ' +
    'lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue ' +
    'lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose ' +
    'moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue ' +
    'saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen'
  ).split(' '),
);
const COLOR_FUNCTIONS = new Set(['rgb', 'rgba', 'hsl', 'hsla', 'hwb', 'lab', 'lch', 'oklab', 'oklch']);
const LENGTH_UNITS = new Set(['px', 'rem', 'em', 'vh', 'vw', 'vmin', 'vmax', 'ch', 'ex', 'pt']);
const ANGLE_UNITS = new Set(['', '%', 'deg', 'rad', 'turn']);

type Kind = 'color' | 'size' | 'number' | 'duration' | 'font' | 'shadow';
type Item = { type: 'color' | 'length' | 'zero' | 'number' | 'percent' | 'time' | 'string' | ',' } | { type: 'word'; word: string };

/** No alternative repeats a group that repeats, so none backtracks. */
const VALUE_TOKEN = /( +)|#([0-9a-fA-F]+)|([+-]?(?:\d+(?:\.\d+)?|\.\d+))([A-Za-z]+|%)?|"([A-Za-z0-9 _.-]*)"|'([A-Za-z0-9 _.-]*)'|(-?[A-Za-z_][A-Za-z0-9_-]*)(\()?|([,/)])/y;

function numberItem(digits: string, unit: string): Item | null {
  if (unit === '') return { type: Number(digits) === 0 ? 'zero' : 'number' };
  if (unit === '%') return { type: 'percent' };
  if (unit === 's' || unit === 'ms') return { type: 'time' };
  return LENGTH_UNITS.has(unit) ? { type: 'length' } : null;
}

/**
 * The closed grammar of a value: colors, numbers with a unit, words, quoted family names and commas. It has
 * no escape, bracket, brace, semicolon nor `<`, and the only functions are colors, so nothing in it can
 * fetch, run, or end the declaration or the `<style>` it is in. `null` if the text is anything else.
 */
function valueItems(value: string): Item[] | null {
  const items: Item[] = [];
  /** The numbers read so far of the color function being read, or `null` outside one. */
  let args: number | null = null;
  VALUE_TOKEN.lastIndex = 0;
  while (VALUE_TOKEN.lastIndex < value.length) {
    const match = VALUE_TOKEN.exec(value);
    if (!match) return null;
    const [, space, hex, digits, unit = '', double, single, word, call, mark] = match;
    if (space !== undefined) continue;
    if (args !== null) {
      if (digits !== undefined && ANGLE_UNITS.has(unit)) args += 1;
      else if (word?.toLowerCase() === 'none' && !call) args += 1;
      else if (mark === ')') {
        if (args < 3) return null;
        items.push({ type: 'color' });
        args = null;
      } else if (mark !== ',' && mark !== '/') return null;
    } else if (hex !== undefined) {
      if (![3, 4, 6, 8].includes(hex.length)) return null;
      items.push({ type: 'color' });
    } else if (digits !== undefined) {
      const item = numberItem(digits, unit);
      if (!item) return null;
      items.push(item);
    } else if (double !== undefined || single !== undefined) items.push({ type: 'string' });
    else if (word !== undefined && call) {
      if (!COLOR_FUNCTIONS.has(word.toLowerCase())) return null;
      args = 0;
    } else if (word !== undefined) items.push(NAMED_COLORS.has(word.toLowerCase()) ? { type: 'color' } : { type: 'word', word: word.toLowerCase() });
    else if (mark === ',') items.push({ type: ',' });
    else return null;
  }
  return args === null && items.length > 0 ? items : null;
}

function commaGroups(items: readonly Item[]): Item[][] {
  const groups: Item[][] = [[]];
  for (const item of items) {
    if (item.type === ',') groups.push([]);
    else groups.at(-1)!.push(item);
  }
  return groups;
}

const isLength = (item: Item): boolean => item.type === 'length' || item.type === 'zero';

function isShadow(group: readonly Item[]): boolean {
  const lengths = group.filter(isLength).length;
  const colors = group.filter((item) => item.type === 'color').length;
  const insets = group.filter((item) => item.type === 'word' && item.word === 'inset').length;
  return lengths >= 2 && lengths <= 4 && colors <= 1 && insets <= 1 && colors + insets > 0 && lengths + colors + insets === group.length;
}

function isFamily(group: readonly Item[]): boolean {
  if (group.length === 1 && group[0]!.type === 'string') return true;
  return group.length > 0 && group.every((item) => item.type === 'word' && item.word !== 'none' && item.word !== 'inset');
}

/** What a value can be; empty when it is not of the grammar. */
function kindsOf(value: string): Kind[] {
  if (value.length > DESIGN_VARIABLE_VALUE_MAX_LENGTH || value !== value.trim()) return [];
  const items = valueItems(value);
  if (!items) return [];
  const [first] = items;
  const only = items.length === 1 ? first!.type : null;
  const groups = commaGroups(items);
  const is: Record<Kind, boolean> = {
    color: only === 'color',
    size: items.length <= 4 && items.every((item) => isLength(item) || item.type === 'percent'),
    number: only === 'number' || only === 'zero',
    duration: only === 'time',
    font: groups.every(isFamily),
    shadow: (first!.type === 'word' && first!.word === 'none' && items.length === 1) || groups.every(isShadow),
  };
  return (Object.keys(is) as Kind[]).filter((kind) => is[kind]);
}

/** A new value is of the grammar and of the kind the variable already holds, when that can be told. */
function assertValue({ name, value }: DesignVariableChange, previous: ReadonlySet<string>): void {
  const kinds = kindsOf(value);
  const held = new Set([...previous].flatMap(kindsOf));
  if (kinds.length === 0) {
    throw new DesignVariableError('invalid_value', `${name} takes a color, a size, a number, a duration, a font family list or a shadow, written out`);
  }
  if (held.size > 0 && !kinds.some((kind) => held.has(kind))) throw new DesignVariableError('invalid_value', `${name} holds a ${[...held].join(' or ')}`);
}

const BEFORE_A_VALUE = /[a-z0-9_.#-]/;
const AFTER_A_VALUE = /[a-z0-9_.%-]/;

function occurrences(haystack: string, needle: string): number {
  let count = 0;
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + needle.length)) {
    if (!BEFORE_A_VALUE.test(haystack[at - 1] ?? '') && !AFTER_A_VALUE.test(haystack[at + needle.length] ?? '')) count += 1;
  }
  return count;
}

/** Zero, `none` and single characters are everywhere and would say nothing. */
function countLiterals(written: readonly string[], previous: readonly string[]): { value: string; count: number }[] {
  const haystack = written.join('\n').toLowerCase();
  // A long one would make each search cost its length times the design's.
  const searchable = (value: string) => value.length > 1 && value.length <= DESIGN_VARIABLE_VALUE_MAX_LENGTH && value !== 'none';
  const needles = [...new Set(previous.map((value) => value.toLowerCase()))].filter(searchable).slice(0, MAX_LITERALS);
  return needles.map((value) => ({ value, count: occurrences(haystack, value) })).filter(({ count }) => count > 0);
}

function splice(content: string, edits: readonly { start: number; end: number; value: string }[]): string {
  const parts: string[] = [];
  let copied = 0;
  for (const { start, end, value } of edits) {
    parts.push(content.slice(copied, start), value);
    copied = end;
  }
  parts.push(content.slice(copied));
  return parts.join('');
}

/** Every declaration of each variable gets its new value. All of the variables must exist, or nothing is done. */
export function replaceDesignVariables(files: readonly DesignSourceFile[], changes: readonly DesignVariableChange[]): DesignVariableReplacement {
  const read = readFiles(files);
  const all = findAll(read);
  const grouped = byName(all);
  const values = new Map(changes.map(({ name, value }) => [name, value]));
  const variables = changes.map((change) => {
    const found = grouped.get(change.name);
    if (!found) throw new DesignVariableError('unknown_variable', `the design declares no variable ${change.name}`);
    const previous = new Set(found.map((declaration) => declaration.value));
    assertValue(change, previous);
    previous.delete(change.value);
    return { ...change, previous: [...previous].slice(0, MAX_VALUES) };
  });

  const edits = all.filter((declaration) => values.has(declaration.name) && values.get(declaration.name) !== declaration.value);
  const byFile = new Map<number, { start: number; end: number; value: string }[]>();
  for (const { file, name, start, end } of edits) {
    const list = byFile.get(file);
    const edit = { start, end, value: values.get(name)! };
    if (list) list.push(edit);
    else byFile.set(file, [edit]);
  }

  const written = [...all.filter((declaration) => !values.has(declaration.name)).map((declaration) => declaration.value), ...read.flatMap((file) => file.inline)];
  return {
    files: [...byFile].sort(([a], [b]) => a - b).map(([index, list]) => ({ path: read[index]!.file.path, content: splice(read[index]!.file.content, list) })),
    variables: variables.map((variable) => ({ ...variable, previous: variable.previous.map(shown) })),
    literals: countLiterals(written, variables.flatMap((variable) => variable.previous)),
    screens: screensOf(read)(new Set(byFile.keys())),
  };
}

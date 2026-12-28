/**
 * A design system from text (SDD-153, WO-1005 and WO-1013) in the format a project's systems have, validated
 * by the same contracts. The source is untrusted: it is only read, links and markup are dropped from the
 * prose, and a token outside the grammar is left out and reported.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { designSystemDocumentSchema, designTokenNameSchema, isTokenValue, type DesignSystemDocument, type DesignTokens, type TokenKind } from '@prdm/contracts';
import { CONTENT_ROOT, readContent } from './catalog.js';

const DEFAULT_CATEGORY = 'Centurion';

/** Which group a token goes in by its name; a name with no group is a color if its value is one. */
const GROUPS: readonly (readonly [Exclude<TokenKind, 'color'>, RegExp])[] = [
  ['typography', /^--(?:font|text|leading|tracking|weight|stretch)(?:-|$)/],
  ['spacing', /^--(?:space|section|container)(?:-|$)/],
  ['radius', /^--radius(?:-|$)/],
  ['shadow', /^--(?:elev|shadow|sombra|focus-ring)(?:-|$)/],
];

const MAX_NESTING = 4;

/** By hand: a pattern for this is quadratic on comments that never close. */
function withoutComments(css: string): string {
  let result = '';
  let at = 0;
  for (let open = css.indexOf('/*'); open >= 0; open = css.indexOf('/*', at)) {
    const close = css.indexOf('*/', open + 2);
    if (close < 0) break;
    result += css.slice(at, open);
    at = close + 2;
  }
  return result + css.slice(at);
}

/** The declarations of the root, light and dark apart. Other media queries are about layout and are skipped. */
function declarations(css: string): Record<'light' | 'dark', Map<string, string>> {
  const found = { light: new Map<string, string>(), dark: new Map<string, string>() };
  const source = withoutComments(css);
  const walk = (text: string, dark: boolean, nesting: number): void => {
    let at = 0;
    while (at < text.length) {
      const open = text.indexOf('{', at);
      if (open < 0) return;
      let depth = 1;
      let end = open + 1;
      for (; end < text.length && depth > 0; end += 1) depth += text[end] === '{' ? 1 : text[end] === '}' ? -1 : 0;
      const selector = text.slice(at, open).trim();
      const body = text.slice(open + 1, end - 1);
      const asksDark = dark || /prefers-color-scheme:\s*dark|data-theme=["']?dark/.test(selector);
      if (selector.startsWith('@media')) {
        if (asksDark && nesting < MAX_NESTING) walk(body, true, nesting + 1);
      } else if (selector.includes(':root')) {
        for (const [, name, value] of body.matchAll(/(?<![\w-])(--[\w-]{1,64})\s*:\s*([^;]+)(?:;|$)/g)) found[asksDark ? 'dark' : 'light'].set(name!, value!.trim());
      }
      at = end;
    }
  };
  walk(source, false, 0);
  return found;
}

export function convertTokens(css: string): { tokens: DesignTokens; omitted: string[] } {
  const tokens: DesignTokens = { color: { light: {}, dark: {} }, typography: {}, spacing: {}, radius: {}, shadow: {} };
  const omitted: string[] = [];
  const { light, dark } = declarations(css);
  for (const [theme, map] of [['light', light], ['dark', dark]] as const) {
    for (const [name, value] of map) {
      const kind: TokenKind = GROUPS.find(([, pattern]) => pattern.test(name))?.[0] ?? 'color';
      const group = kind === 'color' ? tokens.color[theme] : theme === 'light' ? tokens[kind] : null;
      if (group && designTokenNameSchema.safeParse(name).success && isTokenValue(kind, value)) group[name] = value;
      else omitted.push(name);
    }
  }
  return { tokens, omitted };
}

/** Prose with no markup and no address: it ends up in prompts and in the catalog. */
export const plainProse = (text: string): string =>
  text
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style)\b[\s\S]*?(<\/\1>|$)/gi, '')
    .replace(/<\/?[a-z][^<>]{0,2000}>/gi, '')
    .replace(/!?\[([^[\]\n]{0,300})\]\([^()\n]{0,2000}\)/g, '$1')
    .replace(/\b(?:[a-z][a-z0-9+.-]{0,30}:\/\/|www\.|data:|javascript:)\S*/gi, '')
    .trim();

/** The body of the `## … <title>` section of a DESIGN.md. */
function section(markdown: string, title: string): string {
  const lines = markdown.split('\n');
  const start = lines.findIndex((line) => line.startsWith('## ') && line.includes(title));
  if (start < 0) return '';
  const end = lines.findIndex((line, i) => i > start && line.startsWith('## '));
  return lines.slice(start + 1, end < 0 ? undefined : end).join('\n');
}

export interface SystemSource {
  name: string;
  /** The upstream `DESIGN.md`, if it has one. */
  design?: string;
  rules: string;
  tokensCss: string;
  /** Markup by file name. */
  components: Record<string, string>;
}

export function convertSystem({ name, design = '', rules, tokensCss, components }: SystemSource): { document: DesignSystemDocument; omitted: string[] } {
  const { tokens, omitted } = convertTokens(tokensCss);
  const document = designSystemDocumentSchema.parse({
    name,
    category: /^> Category:\s*(.+)$/m.exec(design)?.[1]?.trim() ?? DEFAULT_CATEGORY,
    rules: plainProse(rules),
    voice: plainProse(section(design, 'Voice')),
    imageRules: plainProse(section(design, 'Imagery')),
    tokens,
    components: Object.entries(components)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([file, source]) => {
        const comment = /^<!--\s*([^\n]+?)\s*-->\n?/.exec(source);
        return { name: file.replace(/\.html$/, ''), description: comment?.[1] ?? '', markup: source.slice(comment?.[0].length ?? 0) };
      }),
  });
  return { document, omitted };
}

/** The text of `systems/<id>/document.json` for one of the package's systems. */
export async function renderShippedDocument(id: string, root: string = CONTENT_ROOT): Promise<{ text: string; omitted: string[] }> {
  const files = await readContent(join(root, 'systems', id));
  const design = await readFile(join(root, 'upstream/design-systems', id, 'DESIGN.md'), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  const components = Object.fromEntries(Object.entries(files).filter(([path]) => path.startsWith('components/')).map(([path, markup]) => [path.slice('components/'.length), markup]));
  const name = /^name:\s*(.+)$/m.exec(files['system.md'] ?? '')?.[1]?.trim() ?? id;
  const { document, omitted } = convertSystem({ name, design, rules: files['RULES.md'] ?? '', tokensCss: files['tokens.css'] ?? '', components });
  return { text: `${JSON.stringify(document, null, 2)}\n`, omitted };
}

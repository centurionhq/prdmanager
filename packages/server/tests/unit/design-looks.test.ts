/**
 * WO-1027, WO-1026 and WO-1029 (SDD-154 F5-05, F5-06, F5-08): what a skill carries beyond its required files.
 * A look is an alternative token block, its composition rules and one slide or section; a guide is written
 * advice. Both say which upstream skill they were adapted from, and neither may break a delivery.
 */
import { loadDesignSystems, loadInventory, loadSkillCatalog, type Skill } from '@prdm/design-content';
import { describe, expect, test } from 'vitest';
import { colorsIn, lintDesign } from '../../src/design/lint.js';
import { validateDesign } from '../../src/design/validate.js';

const catalog = await loadSkillCatalog();
const inventory = await loadInventory();
const TOKEN_BLOCK = /(\/\* tokens:start[^\n]*\n)([\s\S]*?)(\n\/\* tokens:end \*\/)/;

const under = (folder: string) => catalog.offered.flatMap((skill) => [...skill.files.keys()].filter((path) => path.startsWith(`references/${folder}/`)).map((path) => [`${skill.id}/${path.slice(folder.length + 12)}`, skill, path] as const));
const LOOKS = under('looks');
const GUIDES = under('guides');
const fence = (content: string, lang: string) => [...content.matchAll(new RegExp(`\`\`\`${lang}\\n([\\s\\S]*?)\\n\`\`\``, 'g'))].map((match) => match[1]!);
const sourcesOf = (content: string) => [...content.matchAll(/`((?:skills|design-templates)\/[a-z0-9-]+)`/g)].map((match) => match[1]!);
const tokensOf = (css: string) => Object.fromEntries([...css.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)].map((match) => [match[1]!, match[2]!.trim()]));

/** The seed's token block with the look's variables over it. */
function dressed(skill: Skill, look: string): { html: string; tokens: Record<string, string> } {
  const [tokens, composition] = fence(look, 'css');
  const seed = skill.files.get('seed.html')!;
  const merged = { ...tokensOf(TOKEN_BLOCK.exec(seed)![2]!), ...tokensOf(tokens!) };
  const block = `:root {\n${Object.entries(merged).map(([name, value]) => `  ${name}: ${value};`).join('\n')}\n}`;
  const html = seed
    .replace(TOKEN_BLOCK, (_all, start: string, _old, end: string) => `${start}${block}${end}`)
    .replace('</style>', () => `${composition}\n</style>`)
    .replace(/<body>[\s\S]*<\/body>/, () => `<body>\n${fence(look, 'html').join('\n')}\n</body>`);
  return { html, tokens: merged };
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
const centurion = (await loadDesignSystems()).find((system) => system.id === 'centurion')!;
const contrast = (a: string, b: string) => {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high! + 0.05) / (low! + 0.05);
};

test('every upstream skill that had content to adapt is in the catalog', () => {
  expect(inventory.filter((card) => card.reason?.includes('todavía sin adaptar')).map((card) => card.upstream)).toEqual([]);
});

test('a look or a guide exists for each of the 41 upstream decks', () => {
  const sources = new Set(LOOKS.flatMap(([, skill, path]) => sourcesOf(skill.files.get(path)!)));
  const decks = inventory.filter((card) => card.upstream.startsWith('design-templates/html-ppt-') && !/-(course-module|pitch-deck|presenter-mode-reveal|product-launch|tech-sharing|weekly-report)$/.test(card.upstream));

  expect(decks).toHaveLength(41);
  expect(decks.filter((card) => !sources.has(card.upstream)).map((card) => card.upstream)).toEqual([]);
});

describe.each(LOOKS)('the look %s', (_name, skill, path) => {
  const look = skill.files.get(path)!;

  test('names a source the inventory holds as ready, and is listed and pointed to', async () => {
    const card = inventory.filter((known) => sourcesOf(look).includes(known.upstream));

    expect(card.length).toBeGreaterThan(0);
    expect(card.filter((known) => known.status !== 'ready')).toEqual([]);
    expect(skill.files.get('references/looks.md')).toContain(path);
    expect(skill.instructions).toContain('references/looks.md');
  });

  test('passes the delivery check and the linter with its own tokens', () => {
    const { html } = dressed(skill, look);
    const files = [{ path: 'index.html', content: html }];

    expect(fence(look, 'css')).toHaveLength(2);
    expect(fence(look, 'html').length).toBeGreaterThan(0);
    expect(validateDesign(files, { kind: skill.kinds[0] }).filter((issue) => issue.code !== 'broken_reference')).toEqual([]);
    expect(lintDesign(files, { allowedColors: colorsIn(TOKEN_BLOCK.exec(html)![2]!) }).filter((finding) => finding.severity === 'P0')).toEqual([]);
    expect(look).not.toMatch(/url\(|@import|https?:|<script|\son\w+=/i);
  });

  test('sizes its paragraphs with a selector that wins over the slide’s own', () => {
    const [, composition] = fence(look, 'css');
    const onText = new Set(fence(look, 'html').flatMap((snippet) => [...snippet.matchAll(/<(?:p|li)\b[^>]*class="([^"]+)"/g)].flatMap((match) => match[1]!.split(' '))));
    // `.slide p` and `.slide li` set a size: a class alone never beats them.
    const lost = [...composition!.matchAll(/([^{}\n]+)\{[^{}]*font-size[^{}]*\}/g)].flatMap((rule) => rule[1]!.split(',').map((selector) => selector.trim())).filter((selector) => /^\.[\w-]+$/.test(selector) && onText.has(selector.slice(1)));

    expect(lost).toEqual([]);
  });

  test('lends its composition to a design system without adding a color to it', () => {
    const [, composition] = fence(look, 'css');
    const seed = skill.files.get('seed.html')!;
    const html = seed
      .replace(TOKEN_BLOCK, () => centurion.tokens)
      .replace('</style>', () => `${composition}\n</style>`)
      .replace(/<body>[\s\S]*<\/body>/, () => `<body>\n${fence(look, 'html').join('\n')}\n</body>`);
    const classes = fence(look, 'html').flatMap((snippet) => [...snippet.matchAll(/class="([^"]+)"/g)].flatMap((match) => match[1]!.split(' ')));

    expect(colorsIn(composition!)).toEqual([]);
    expect(lintDesign([{ path: 'index.html', content: html }], { allowedColors: colorsIn(centurion.tokens) }).filter((finding) => finding.severity === 'P0')).toEqual([]);
    expect([...new Set(classes)].filter((name) => !new RegExp(`\\.${name}(?![\\w-])`).test(html))).toEqual([]);
  });

  test('can be read: text on the page, on a surface, on the accent and on its blocks', () => {
    const { tokens } = dressed(skill, look);
    const pairs = [['--fg', '--bg'], ['--fg', '--surface'], ['--muted', '--bg'], ['--muted', '--surface'], ['--accent-contrast', '--accent']] as const;

    const blocks = Object.keys(tokens).filter((name) => /^--block-\d$/.test(name)).map((name) => ['--block-ink', name] as const);

    expect([...pairs, ...blocks].filter(([text, back]) => contrast(tokens[text]!, tokens[back]!) < 4.5)).toEqual([]);
  });
});

describe.each(GUIDES)('the guide %s', (_name, skill, path) => {
  const guide = skill.files.get(path)!;

  test('names a ready source, is pointed to by its skill and loads nothing', () => {
    const cards = inventory.filter((known) => sourcesOf(guide).includes(known.upstream));

    expect(cards.length).toBeGreaterThan(0);
    expect(cards.filter((known) => known.status !== 'ready')).toEqual([]);
    expect(skill.instructions).toContain(path);
    expect(guide).not.toMatch(/url\(|@import|https?:|<script|\son\w+=/i);
  });
});

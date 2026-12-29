/**
 * WO-939 (SDD-141 F2-22, ADR-014 D1/D3): the initial catalog beside Centurion's own system. Each one takes
 * its tokens from the imported copy, speaks the names every design uses and fails here when it drifts.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { IMPORTED, renderImportedSystem, renderImportedTokens } from '../../scripts/generate-imported-systems.mjs';
import { CONTENT_ROOT, loadDesignSystems, loadSkillCatalog, readContent } from '../../src/catalog.js';
import { promptLayer } from '../../src/design-system.js';

const IDS = ['clean', 'contemporary', 'corporate', 'default', 'editorial', 'elegant', 'enterprise', 'minimal', 'mono', 'professional', 'sleek'];

const used = (text: string) => [...new Set([...text.matchAll(/var\((--[\w-]+)/g)].map((match) => match[1]!))];

/** What each token is worth at the root: the last declaration wins and `var()` is followed. */
function tokensOf(css: string): (name: string) => string | undefined {
  const declared = new Map([...css.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((match) => [match[1]!, match[2]!.trim()]));
  const resolve = (name: string): string | undefined => declared.get(name)?.replace(/var\((--[\w-]+)\)/g, (_all, other: string) => resolve(other) ?? '');
  return resolve;
}

type Rgb = number[];

/** `#rrggbb`, or a `color-mix` of two of them (close enough to oklab for a contrast floor). */
function rgb(value: string): Rgb {
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (hex) return [0, 2, 4].map((at) => parseInt(hex[1]!.slice(at, at + 2), 16));
  const mix = /^color-mix\(in srgb, (#[0-9a-f]{6}), (#[0-9a-f]{6}) (\d+)%\)$/i.exec(value);
  if (!mix) throw new Error(`not a color this test reads: ${value}`);
  const share = Number(mix[3]) / 100;
  const second = rgb(mix[2]!);
  return rgb(mix[1]!).map((channel, i) => channel * (1 - share) + second[i]! * share);
}

function luminance(color: Rgb): number {
  const [r, g, b] = color.map((channel) => (channel / 255 <= 0.04045 ? channel / 255 / 12.92 : ((channel / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(rgb(a)), luminance(rgb(b))].sort((x, y) => y - x);
  return (light! + 0.05) / (dark! + 0.05);
}

const imported = async () => (await loadDesignSystems()).filter((system) => system.id !== 'centurion');

describe('the imported design systems', () => {
  test('are a handful beside Centurion, which stays first', async () => {
    expect((await loadDesignSystems()).map((system) => system.id)).toEqual(['centurion', ...IDS]);
    expect(Object.keys(IMPORTED).sort()).toEqual(IDS);
  });

  test('each comes from files of the pinned import', async () => {
    const allowlist = JSON.parse(await readFile(join(CONTENT_ROOT, 'allowlist.json'), 'utf8')) as string[];

    expect(allowlist).toEqual(expect.arrayContaining(IDS.flatMap((id) => [`design-systems/${id}/DESIGN.md`, `design-systems/${id}/tokens.css`])));
  });

  test.each(IDS)('%s: its committed files are what the generator writes from the imported tokens', async (id) => {
    const expected = await renderImportedSystem(id);
    const committed = await readContent(join(CONTENT_ROOT, 'systems', id));

    expect(Object.keys(committed).sort(), 'run: node packages/design-content/scripts/generate-imported-systems.mjs').toEqual(['RULES.md', 'document.json', 'system.md', ...Object.keys(expected)].sort());
    for (const [path, content] of Object.entries(expected)) expect(committed[path], path).toBe(content);
  });

  test('defines every token that its components and every skill seed use', async () => {
    const { offered } = await loadSkillCatalog();
    const seeds = offered.map((skill) => [skill.id, skill.files.get('seed.html')!]);
    const missing = (await imported()).flatMap((system) => {
      const value = tokensOf(system.tokens);
      const sources = [...system.components.map((component) => [component.name, component.markup]), ...seeds];
      return sources.flatMap(([name, text]) => used(text!).filter((token) => !value(token)).map((token) => `${system.id}/${name}: ${token}`));
    });

    expect(missing).toEqual([]);
  });

  test('has sample components', async () => {
    for (const system of await imported()) expect(system.components.map((component) => component.name), system.id).toEqual(['button', 'panel', 'text-field']);
  });

  test.each(IDS)('%s: text is readable on what it sits on (WCAG AA)', async (id) => {
    const value = tokensOf((await imported()).find((system) => system.id === id)!.tokens);
    const pairs = [
      ['--fg', '--bg'],
      ['--fg', '--surface'],
      ['--muted', '--bg'],
      ['--muted', '--surface'],
      ['--accent-contrast', '--accent'],
      ['--warning', '--surface'],
    ];
    const unreadable = pairs.filter(([text, ground]) => contrast(value(text!)!, value(ground!)!) < 4.5);

    expect(unreadable).toEqual([]);
  });

  test('its prompt layer carries rules and tokens but none of the imported comments', async () => {
    for (const system of await imported()) {
      const layer = promptLayer(system);

      expect(layer, system.id).toContain(system.rules.trim());
      expect(layer, system.id).toContain('--accent-contrast');
      expect(system.tokens.match(/\/\*/g), system.id).toHaveLength(2);
    }
  });
});

describe('renderImportedTokens', () => {
  const upstream = ':root {\n  /* a comment with #123456\n     on two lines */\n  --accent-on: #fff;   /* trailing */\n\n  --muted: #777777;\n}\n';

  test('drops the upstream comments and blank lines, keeps the declarations and adds the common names', () => {
    const tokens = renderImportedTokens('demo', upstream, {});

    expect(tokens).not.toMatch(/#123456|trailing|\n\n\n/);
    expect(tokens).toContain(':root {\n  --accent-on: #fff;\n  --muted: #777777;\n}');
    expect(tokens).toContain('--accent-contrast: var(--accent-on);');
  });

  test('a system’s own adjustments come last, so they win', () => {
    const tokens = renderImportedTokens('demo', upstream, { '--muted': '#666666' });

    expect(tokens.lastIndexOf('--muted: #666666;')).toBeGreaterThan(tokens.indexOf('--muted: #777777;'));
  });
});

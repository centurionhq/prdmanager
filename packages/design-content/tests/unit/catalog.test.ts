/**
 * WO-933 (SDD-141 F2-16, ADR-014 D5/D6): the catalog of skills, what of it is offered, and the check that
 * adapted content carries nothing of the upstream's runtime.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { loadSkillCatalog, readContent, type SkillCatalog } from '../../src/catalog.js';

const md = (frontmatter: string, body = 'Body.') => `---\n${frontmatter}\n---\n${body}\n`;
let root: string;
let catalog: SkillCatalog;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'prdm-catalog-'));
  const files: Record<string, string> = {
    'skills/web/SKILL.md': md('name: Web\nwhen: One screen\nkinds: web_prototype\nstatus: ready'),
    'skills/web/seed.html': '<!doctype html>',
    'skills/web/references/layouts.md': '# L',
    'skills/web/references/checklist.md': '## P0\n## P1\n## P2\n',
    'skills/video/SKILL.md': md('name: Video\nwhen: A clip\nstatus: needs_provider\nreason: No video provider.'),
    'craft/color.md': '# Color',
  };
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  catalog = await loadSkillCatalog(root);
});
afterAll(() => rm(root, { recursive: true, force: true }));

describe('the catalog', () => {
  test('lists every skill, and offers only the ready ones', () => {
    expect(catalog.skills.map((skill) => [skill.id, skill.status])).toEqual([
      ['video', 'needs_provider'],
      ['web', 'ready'],
    ]);
    expect(catalog.offered.map((skill) => skill.id)).toEqual(['web']);
  });

  test('its index is one line per offered skill: name and when to use it', () => {
    expect(catalog.index()).toBe('- web (web_prototype): Web. One screen');
  });

  test('a ready skill can read its own files and the craft references, nothing else', () => {
    const web = catalog.get('web')!;

    expect(catalog.filesOf(web)).toEqual(['references/checklist.md', 'references/layouts.md', 'seed.html', 'craft/color.md']);
    expect(catalog.read(web, 'craft/color.md')).toBe('# Color');
    for (const path of ['SKILL.md', '../video/SKILL.md', 'craft/../skills/web/SKILL.md', '__proto__']) expect(catalog.read(web, path)).toBeNull();
  });

  test('a directory that does not exist is an empty one', async () => {
    const empty = await mkdtemp(join(tmpdir(), 'prdm-catalog-'));

    await expect(loadSkillCatalog(empty)).resolves.toMatchObject({ skills: [], offered: [] });
    await rm(empty, { recursive: true, force: true });
  });
});

describe('skills grouped in folders', () => {
  const put = async (base: string, path: string, content: string) => {
    await mkdir(dirname(join(base, path)), { recursive: true });
    await writeFile(join(base, path), content);
  };

  test('are listed by their own id, and two of one id are refused', async () => {
    const base = await mkdtemp(join(tmpdir(), 'prdm-catalog-'));
    const manifest = md('name: A\nwhen: B\nstatus: no_content\nreason: C');
    await put(base, 'skills/deck/pitch/SKILL.md', manifest);
    expect((await loadSkillCatalog(base)).skills.map((skill) => skill.id)).toEqual(['pitch']);

    await put(base, 'skills/pitch/SKILL.md', manifest);
    await expect(loadSkillCatalog(base)).rejects.toThrow(/pitch/);
    await rm(base, { recursive: true, force: true });
  });
});

describe('adapted content', () => {
  // `skills/index.json` is left out: it names the upstream’s folders, and no agent reads it.
  const PACKAGE = resolve(import.meta.dirname, '../..');
  const FORBIDDEN: [string, RegExp][] = [
    ['an external URL', /\b(?:https?|wss?):\/\/(?!www\.w3\.org\/)/i],
    ['a protocol-relative URL', /(?:src|href)\s*=\s*["']\/\/|url\(\s*["']?\/\//i],
    ['a script', /<script\b|\son[a-z]+\s*=\s*["']|javascript:/i],
    ['an <artifact> block', /<\/?artifact\b/i],
    ['a terminal command', /^\s*\$ |```(?:bash|sh|shell|zsh)\b|\b(?:npm|npx|pnpm|yarn|curl|wget|sudo|git clone|pip install)\s/im],
    ['telemetry', /\b(?:analytics|telemetry|posthog|sentry|gtag|sendBeacon)\b/i],
    ['the upstream’s name', /open[\s-]?design/i],
  ];

  test.each(FORBIDDEN)('carries no %s', async (_name, pattern) => {
    const files = await Promise.all(['skills', 'systems', 'craft'].map(async (dir) => Object.entries(await readContent(join(PACKAGE, dir))).map(([path, content]) => ({ path: `${dir}/${path}`, content }))));

    expect(files.flat().filter((file) => file.path !== 'skills/index.json' && pattern.test(file.content)).map((file) => file.path)).toEqual([]);
  });

  test('each pattern does catch what it names', () => {
    const samples = ['see https://example.com', '<img src="//cdn.example/x.png">', '<script></script>', '<artifact type="x">', 'run npm install', 'gtag(1)', 'made with Open Design'];

    FORBIDDEN.forEach(([name, pattern], i) => expect(pattern.test(samples[i]!), name).toBe(true));
  });

  test('the upstream copies are never part of what is loaded', async () => {
    const source = await readFile(join(PACKAGE, 'src/catalog.ts'), 'utf8');

    expect(source).not.toContain("'upstream'");
  });
});

test('every shipped skill that is offered demands the anti-generic craft rules, and can read them', async () => {
  const catalog = await loadSkillCatalog();

  expect(catalog.offered.length).toBeGreaterThan(0);
  for (const skill of catalog.offered) {
    expect(skill.required).toContain('craft/anti-generic.md');
    expect(catalog.read(skill, 'craft/anti-generic.md')).toContain('generic');
    expect(skill.instructions).toContain('craft/anti-generic.md');
  }
});

/**
 * WO-982 (SDD-144 H-13): a skill carries a seed, layouts and a P0/P1/P2 checklist that are read before
 * anything is written, and a design system reaches the model in two layers.
 */
import { describe, expect, test } from 'vitest';
import { parseDesignSystem, promptLayer, readComponent } from '../../src/design-system.js';
import { PAGE_MAX_BYTES, pageOf } from '../../src/pages.js';
import { ANTI_GENERIC_PATH, createReadingLedger, parseSkill, REQUIRED_SKILL_FILES } from '../../src/skill.js';

const skillMd = (frontmatter: Record<string, string>, body = 'Do the thing.') => `---\n${Object.entries(frontmatter).map(([key, value]) => `${key}: ${value}`).join('\n')}\n---\n\n${body}\n`;
const READY = { name: 'Web prototype', when: 'A single screen', kinds: 'web_prototype, landing', status: 'ready' };
const FILES = {
  'seed.html': '<!doctype html><html></html>',
  'references/layouts.md': '# Layouts',
  'references/checklist.md': '## P0\n- a\n## P1\n- b\n## P2\n- c\n',
};
const skill = (files: Record<string, string> = {}, frontmatter: Record<string, string> = READY) => parseSkill('web-prototype', { 'SKILL.md': skillMd(frontmatter), ...FILES, ...files });

describe('the skill format', () => {
  test('reads the frontmatter, the instructions and what must be read before writing', () => {
    const parsed = skill({ 'references/extra.md': 'x' });

    expect(parsed).toMatchObject({ id: 'web-prototype', name: 'Web prototype', when: 'A single screen', kinds: ['web_prototype', 'landing'], status: 'ready', instructions: 'Do the thing.' });
    expect(parsed.required).toEqual([...REQUIRED_SKILL_FILES, ANTI_GENERIC_PATH]);
    expect([...parsed.files.keys()].sort()).toEqual(['references/checklist.md', 'references/extra.md', 'references/layouts.md', 'seed.html']);
  });

  test.each(REQUIRED_SKILL_FILES)('a ready skill without %s is rejected', (path) => {
    const files = { 'SKILL.md': skillMd(READY), ...FILES } as Record<string, string>;
    delete files[path];

    expect(() => parseSkill('web-prototype', files)).toThrow(path);
  });

  test.each(['P0', 'P1', 'P2'])('a checklist without a %s section is rejected', (level) => {
    expect(() => skill({ 'references/checklist.md': FILES['references/checklist.md'].replace(`## ${level}`, '## other') })).toThrow(level);
  });

  test.each([
    ['no frontmatter', 'Just text'],
    ['an unknown status', skillMd({ ...READY, status: 'soon' })],
    ['an unknown kind', skillMd({ ...READY, kinds: 'hologram' })],
    ['no description of when to use it', skillMd({ ...READY, when: '' })],
    ['not ready and no reason', skillMd({ ...READY, status: 'needs_provider' })],
  ])('rejects a SKILL.md with %s', (_name, content) => {
    expect(() => parseSkill('web-prototype', { 'SKILL.md': content, ...FILES })).toThrow('web-prototype');
  });

  test('a skill that is not ready needs no files, only the reason', () => {
    const parsed = parseSkill('video', { 'SKILL.md': skillMd({ name: 'Video', when: 'A clip', status: 'needs_provider', reason: 'No video provider is configured.' }) });

    expect(parsed).toMatchObject({ status: 'needs_provider', reason: 'No video provider is configured.', kinds: [], required: [] });
  });
});

describe('reading before writing', () => {
  const loaded = () => {
    const ledger = createReadingLedger();
    ledger.load(skill());
    return ledger;
  };

  test('blocks while no skill was loaded', () => {
    expect(createReadingLedger().blocker()).toContain('load_skill');
  });

  test('names what is still unread, and clears once every page of each was read', () => {
    const ledger = loaded();
    ledger.read('web-prototype', 'seed.html', 1, 2);
    ledger.read('web-prototype', 'references/layouts.md', 1, 1);

    expect(ledger.blocker()).toContain('seed.html');
    expect(ledger.blocker()).toContain('references/checklist.md');
    expect(ledger.blocker()).not.toContain('references/layouts.md');

    ledger.read('web-prototype', 'seed.html', 2, 2);
    ledger.read('web-prototype', 'references/checklist.md', 1, 1);
    ledger.read('web-prototype', ANTI_GENERIC_PATH, 1, 1);

    expect(ledger.blocker()).toBeNull();
  });

  test('a page of another skill’s file does not count', () => {
    const ledger = loaded();
    for (const path of REQUIRED_SKILL_FILES) ledger.read('dashboard', path, 1, 1);

    expect(ledger.blocker()).not.toBeNull();
  });
});

test('nothing is written until the rules against generic design were read (PRD-046)', () => {
  const ledger = createReadingLedger();
  ledger.load(skill());
  for (const path of REQUIRED_SKILL_FILES) ledger.read('web-prototype', path, 1, 1);

  expect(ledger.blocker()).toContain('craft/anti-generic.md');

  ledger.read('web-prototype', ANTI_GENERIC_PATH, 1, 1);
  expect(ledger.blocker()).toBeNull();
});

describe('a design system in two layers', () => {
  const system = parseDesignSystem('acme', {
    'system.md': skillMd({ name: 'Acme' }, ''),
    'RULES.md': 'One accent per screen.',
    'tokens.css': ':root { --accent: #123456; }',
    'components/button.html': '<!-- The primary action -->\n<button class="btn">Guardar</button>',
    'components/card.html': '<!-- A group of related facts -->\n<div class="card"></div>',
  });

  test('the prompt layer has the rules, the tokens and an index, but no component markup', () => {
    const layer = promptLayer(system);

    expect(layer).toContain('One accent per screen.');
    expect(layer).toContain('--accent: #123456');
    expect(layer).toContain('- button: The primary action');
    expect(layer).toContain('- card: A group of related facts');
    expect(layer).not.toContain('class="btn"');
  });

  test('a component is read on demand, by name', () => {
    expect(readComponent(system, 'button')).toContain('class="btn"');
    expect(readComponent(system, '../tokens')).toBeNull();
  });

  test('a system without rules or tokens, or a component without a description, is rejected', () => {
    const files = { 'system.md': skillMd({ name: 'Acme' }), 'RULES.md': 'r', 'tokens.css': 't' };

    expect(() => parseDesignSystem('acme', { ...files, 'RULES.md': '' })).toThrow('RULES.md');
    expect(() => parseDesignSystem('acme', { ...files, 'tokens.css': '' })).toThrow('tokens.css');
    expect(() => parseDesignSystem('acme', { ...files, 'components/x.html': '<p></p>' })).toThrow('components/x.html');
  });
});

describe('pages', () => {
  test('short content is one page', () => {
    expect(pageOf('a\nb', 1)).toEqual({ content: 'a\nb', page: 1, pages: 1 });
  });

  test('long content is split without losing or exceeding anything', () => {
    const content = `${'ñ'.repeat(PAGE_MAX_BYTES)}\n${'línea\n'.repeat(3000)}`;
    const first = pageOf(content, 1)!;
    const all = Array.from({ length: first.pages }, (_, i) => pageOf(content, i + 1)!.content);

    expect(first.pages).toBeGreaterThan(2);
    expect(all.join('')).toBe(content);
    expect(all.every((page) => Buffer.byteLength(page, 'utf8') <= PAGE_MAX_BYTES)).toBe(true);
    expect(pageOf(content, first.pages + 1)).toBeNull();
  });
});

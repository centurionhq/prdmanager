/**
 * WO-937 (SDD-141 F2-20, PRD-046 R15.6): the craft rules are available as references, each adapted from an
 * upstream file that is pinned with its sha256 (ADR-014 D1).
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import { loadSkillCatalog, readContent } from '../../src/catalog.js';

const PACKAGE = resolve(import.meta.dirname, '../..');
const SOURCES: Record<string, string[]> = {
  'accessibility.md': ['craft/accessibility-baseline.md'],
  'anti-generic.md': ['craft/anti-ai-slop.md'],
  'color.md': ['craft/color.md'],
  'forms.md': ['craft/form-validation.md'],
  'motion.md': ['craft/animation-discipline.md'],
  'states.md': ['craft/state-coverage.md'],
  'typography.md': ['craft/typography.md', 'craft/typography-hierarchy.md'],
};

describe('the craft references', () => {
  test('cover typography, color, accessibility, states, forms, motion and generic design', async () => {
    expect(Object.keys(await readContent(join(PACKAGE, 'craft')))).toEqual(Object.keys(SOURCES));
  });

  test('every skill can read them', async () => {
    const catalog = await loadSkillCatalog();

    for (const skill of catalog.offered) expect(catalog.filesOf(skill)).toEqual(expect.arrayContaining(['craft/color.md']));
  });

  test('each one’s upstream source is copied unchanged and recorded with its sha256', async () => {
    const manifest = JSON.parse(await readFile(join(PACKAGE, 'UPSTREAM.json'), 'utf8')) as { files: { path: string; sha256: string }[] };
    for (const path of Object.values(SOURCES).flat()) {
      const recorded = manifest.files.find((file) => file.path === path);
      const copy = await readFile(join(PACKAGE, 'upstream', path));

      expect(recorded?.sha256, path).toBe(createHash('sha256').update(copy).digest('hex'));
    }
  });
});

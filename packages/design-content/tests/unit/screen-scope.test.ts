/**
 * What the screen skills ask of a design (SDD-165), from what the first real generation got wrong: stacked
 * filters, a table at half the width, explanations inside the screen and a sidebar nobody asked for.
 */
import { resolve } from 'node:path';
import { beforeAll, describe, expect, test } from 'vitest';
import { readContent } from '../../src/catalog.js';

const PACKAGE = resolve(import.meta.dirname, '../..');
let skills: Record<string, string>;
let craft: Record<string, string>;

beforeAll(async () => {
  [skills, craft] = await Promise.all([readContent(resolve(PACKAGE, 'skills')), readContent(resolve(PACKAGE, 'craft'))]);
});

const p0 = (skill: string) => skills[`${skill}/references/checklist.md`]!.split('## P1')[0]!;
const body = (skill: string) => skills[`${skill}/seed.html`]!.split('<body>')[1]!;

describe.each(['dashboard', 'web-prototype'])('the %s skill', (skill) => {
  test('lays filters out in one row, whatever element holds them', () => {
    expect(skills[`${skill}/seed.html`]).toMatch(/^\.filters \{[^}]*display: flex;[^}]*flex-wrap: wrap;[^}]*max-width: none;/m);
    expect(skills[`${skill}/references/layouts.md`]).toContain('class="filters"');
    expect(p0(skill)).toMatch(/Filters[^\n]*one row/);
  });

  test('wants the main table as wide as the content', () => {
    expect(p0(skill)).toMatch(/table[^\n]*as wide as the content/);
  });

  test('starts with no navigation and forbids what was not asked for', () => {
    expect(body(skill)).not.toMatch(/<(nav|aside)\b|topbar|sidebar/);
    expect(p0(skill)).toMatch(/navigation[^\n]*request/i);
    expect(p0(skill)).toMatch(/explaining the screen/);
  });
});

test('every skill and the reviewer are told to make only what was asked', () => {
  expect(craft['anti-generic.md']).toMatch(/## Only what was asked[\s\S]*sidebar[\s\S]*explain/i);
});

test('every seed already adapts to a 375 px phone (PRD-057)', () => {
  const seeds = Object.entries(skills).filter(([path]) => path.endsWith('seed.html'));

  expect(seeds.length).toBeGreaterThan(30);
  expect(seeds.filter(([, html]) => !/@media \(max-width: 30rem\)/.test(html)).map(([path]) => path)).toEqual([]);
});

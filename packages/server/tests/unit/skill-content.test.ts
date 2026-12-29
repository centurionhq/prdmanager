/**
 * WO-1025 to WO-1029 (SDD-154 F5-04 to F5-08): every offered skill can be followed to a design that is
 * delivered. Its seed, and its seed with any of its layouts pasted in, pass the check made before delivering.
 */
import { loadSkillCatalog } from '@prdm/design-content';
import { describe, expect, test } from 'vitest';
import { validateDesign } from '../../src/design/validate.js';

const catalog = await loadSkillCatalog();
const snippets = (markdown: string) => [...markdown.matchAll(/```html\n([\s\S]*?)\n```/g)].map((found) => found[1]!);

describe('what an offered skill hands the agent', () => {
  test.each(catalog.offered.map((skill) => [skill.id, skill] as const))('%s makes a design that passes the delivery check', (_id, skill) => {
    const seed = catalog.read(skill, 'seed.html')!;
    const layouts = snippets(catalog.read(skill, 'references/layouts.md')!);
    const deck = skill.kinds.includes('deck');
    const slides = deck ? layouts.map((layout, at) => layout.replace(/<section class="slide"( id="[^"]*")?/, `<section class="slide" id="pasted${at}"`)) : layouts;
    const filled = seed.replace(/<\/body>/, () => `${slides.join('\n')}\n</body>`);

    expect(layouts.length).toBeGreaterThan(0);
    const broken = validateDesign([{ path: 'index.html', content: filled }], { kind: skill.kinds[0] }).filter((issue) => issue.code !== 'broken_reference');
    expect(broken).toEqual([]);
  });
});

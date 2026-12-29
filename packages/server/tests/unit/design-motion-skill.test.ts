/** WO-1095 (SDD-156): the animation skill hands over only movement that survives being served. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadSkillCatalog } from '@prdm/design-content';
import { describe, expect, test } from 'vitest';
import { sanitizeDesignHtml } from '../../src/design/sanitize.js';

const catalog = await loadSkillCatalog();
const skill = catalog.offered.find((candidate) => candidate.id === 'motion')!;

describe('the animation skill (WO-1095)', () => {
  const layouts = [...catalog.read(skill, 'references/layouts.md')!.matchAll(/```html\n([\s\S]*?)\n```/g)].map((found) => found[1]!);

  test('is offered for a screen and a graphic, and says there are no scripts', () => {
    expect(skill.kinds).toEqual(['web_prototype', 'graphic']);
    expect(readFileSync(join(import.meta.dirname, '../../../design-content/skills/motion/SKILL.md'), 'utf8')).toContain('Sin scripts');
  });

  test('every layout keeps its movement when served and carries no script', () => {
    const page = catalog.read(skill, 'seed.html')!.replace('</body>', () => `${layouts.join('\n')}</body>`);
    const served = sanitizeDesignHtml(page, 'index.html');

    expect(layouts).toHaveLength(3);
    expect(page).not.toMatch(/<script|\son[a-z]+=/i);
    expect(served.match(/@keyframes/g)).toHaveLength(2);
    expect(served).toContain('<animateMotion');
    expect(served).toContain('prefers-reduced-motion');
  });
});

/**
 * WO-1030 (SDD-154 F5-09): each template is a seed that passes the check made before delivering a design,
 * and that serving it leaves as it is: nothing in it was there to run or to fetch.
 */
import { loadTemplates } from '@prdm/design-content';
import { describe, expect, test } from 'vitest';
import { sanitizeDesignHtml } from '../../src/design/sanitize.js';
import { validateDesign } from '../../src/design/validate.js';

const templates = await loadTemplates();

describe('the templates of the catalog', () => {
  test('there are prototypes and decks', () => {
    expect(templates.filter((template) => template.kinds.includes('deck')).length).toBeGreaterThanOrEqual(3);
    expect(templates.filter((template) => !template.kinds.includes('deck')).length).toBeGreaterThanOrEqual(6);
  });

  test('none speaks of the upstream nor is written in a script the product does not use', () => {
    for (const template of templates) expect(`${template.name} ${template.html}`, template.id).not.toMatch(/open[- ]?design|[\u4e00-\u9fff]/i);
  });

  test.each(templates.map((template) => [template.id, template] as const))('%s passes the delivery check and serving removes nothing', (_id, template) => {
    expect(validateDesign([{ path: 'index.html', content: template.html }], { kind: template.kinds[0] })).toEqual([]);
    expect(sanitizeDesignHtml(template.html, 'index.html')).toBe(template.html);
    expect(template.html).not.toMatch(/<script\b|\son[a-z]+=|javascript:|(?:src|href)="https?:|@import/i);
  });
});

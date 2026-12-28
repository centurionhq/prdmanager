import { describe, expect, test } from 'vitest';
import { DESIGN_REPLACE_HTML_MAX, designPatchSchema } from '../../src/index.js';

describe('replace-element (SDD-161, WO-1142)', () => {
  test('names an element and carries its new HTML', () => {
    const operation = { kind: 'replace-element', id: 'card', html: '<div><button>Ok</button></div>' };

    expect(designPatchSchema.parse(operation)).toEqual(operation);
  });

  test.each([
    { kind: 'replace-element', id: 'card', html: '' },
    { kind: 'replace-element', id: 'card', html: 'x'.repeat(DESIGN_REPLACE_HTML_MAX + 1) },
    { kind: 'replace-element', id: 'a b', html: '<p></p>' },
    { kind: 'replace-element', id: 'card', html: '<p></p>', path: 'x.html' },
    { kind: 'replace-element', id: 'card' },
  ])('refuses %j', (operation) => {
    expect(designPatchSchema.safeParse(operation).success).toBe(false);
  });
});

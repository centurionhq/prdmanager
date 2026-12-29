/**
 * WO-1023 (SDD-154 F5-02, PRD-046 R15.1): the card of a skill, template or prompt of the catalog.
 */
import { describe, expect, test } from 'vitest';
import { catalogEntrySchema } from '../../src/catalog.js';

const ready = { id: 'deck', type: 'skill', name: 'Deck', when: 'Slides', kinds: ['deck'], tools: [], status: 'ready', reason: null, origin: 'own' };

describe('a catalog card', () => {
  test('a ready one has no reason', () => {
    expect(catalogEntrySchema.parse(ready)).toEqual(ready);
    expect(catalogEntrySchema.safeParse({ ...ready, reason: 'why' }).success).toBe(false);
  });

  test.each(['needs_provider', 'needs_code', 'no_content'])('%s needs a reason', (status) => {
    expect(catalogEntrySchema.safeParse({ ...ready, status }).success).toBe(false);
    expect(catalogEntrySchema.safeParse({ ...ready, status, reason: '   ' }).success).toBe(false);
    expect(catalogEntrySchema.safeParse({ ...ready, status, reason: 'No provider.' }).success).toBe(true);
  });

  test('one without a status, with an unknown one or with an unknown field is refused', () => {
    const { status, ...bare } = ready;
    expect(status).toBe('ready');
    for (const card of [bare, { ...ready, status: 'soon' }, { ...ready, origin: 'upstream' }, { ...ready, type: 'plugin' }, { ...ready, script: 'x' }]) {
      expect(catalogEntrySchema.safeParse(card).success).toBe(false);
    }
  });
});

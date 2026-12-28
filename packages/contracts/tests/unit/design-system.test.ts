/** WO-1000: the shapes of a project's design system (PRD-046 R10, SDD-153). */
import { describe, expect, test } from 'vitest';
import { designSystemDocumentSchema, designSystemOriginSchema, designSystemRecordSchema, designSystemStatusSchema } from '../../src/design-system.js';

export const DOCUMENT = {
  name: 'Acme',
  category: 'corporate',
  rules: '# Rules\nUse the accent once per screen.',
  voice: 'Plain and direct.',
  imageRules: 'Line icons, no photographs.',
  tokens: {
    color: { light: { '--bg': '#ffffff' }, dark: { '--bg': '#111111' } },
    typography: { '--font-body': 'Inter, sans-serif' },
    spacing: { '--space-2': '8px' },
    radius: { '--radius-sm': '6px' },
    shadow: { '--elev-raised': '0 2px 8px rgba(0, 0, 0, 0.1)' },
  },
  components: [{ name: 'button', description: 'Actions', markup: '<button>Go</button>' }],
};

const with_ = (patch: Record<string, unknown>) => ({ ...DOCUMENT, ...patch });
const rejects = (value: unknown) => expect(designSystemDocumentSchema.safeParse(value).success).toBe(false);

describe('design system contracts', () => {
  test('accepts a complete document, and fills nothing in', () => {
    expect(designSystemDocumentSchema.parse(DOCUMENT)).toEqual(DOCUMENT);
  });

  test('requires every token group, and light and dark colors', () => {
    const { shadow: _shadow, ...noShadow } = DOCUMENT.tokens;
    rejects(with_({ tokens: noShadow }));
    rejects(with_({ tokens: { ...DOCUMENT.tokens, color: { light: {} } } }));
  });

  test('refuses unknown keys, bad names, bad component names and oversize content', () => {
    rejects(with_({ extra: 1 }));
    rejects(with_({ name: '' }));
    rejects(with_({ tokens: { ...DOCUMENT.tokens, radius: { radius: '1px' } } }));
    rejects(with_({ tokens: { ...DOCUMENT.tokens, radius: { '--x': 'a'.repeat(201) } } }));
    rejects(with_({ tokens: { ...DOCUMENT.tokens, spacing: Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`--s${i}`, '1px'])) } }));
    rejects(with_({ components: [{ name: '../x', description: '', markup: '' }] }));
    rejects(with_({ components: [DOCUMENT.components[0], DOCUMENT.components[0]] }));
    rejects(with_({ rules: 'a'.repeat(20_001) }));
  });

  test('the status is draft or approved and the origin is one of the ways of making one', () => {
    expect(designSystemStatusSchema.options).toEqual(['draft', 'approved']);
    for (const kind of ['shipped', 'manual', 'conversation', 'files', 'import']) expect(designSystemOriginSchema.safeParse({ kind }).success).toBe(true);
    expect(designSystemOriginSchema.safeParse({ kind: 'web' }).success).toBe(false);
  });

  test('a record carries its version, status and origin', () => {
    const record = { id: 's1', name: 'Acme', category: 'corporate', version: 1, status: 'draft', origin: { kind: 'manual' }, approvedVersion: null, document: DOCUMENT, updatedAt: '2026-12-28T00:00:00.000Z' };
    expect(designSystemRecordSchema.parse(record)).toEqual(record);
    expect(designSystemRecordSchema.safeParse({ ...record, version: 0 }).success).toBe(false);
  });
});

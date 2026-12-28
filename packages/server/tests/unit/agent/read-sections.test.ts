/** WO-974 — the section index and pagination of a long body. */
import { describe, expect, test } from 'vitest';
import { truncateToolOutput } from '../../../src/agent/tools/context.js';
import { documentView, indexSections, paginate } from '../../../src/agent/tools/sections.js';

describe('indexSections', () => {
  test('one section per heading, the preamble apart, and headings inside code ignored', () => {
    const lines = ['intro', '## A', 'x', '```', '# not a heading', '```', '## B', 'y'];

    expect(indexSections(lines)).toEqual([
      { section: 1, heading: '(start)', fromLine: 1, toLine: 1 },
      { section: 2, heading: '## A', fromLine: 2, toLine: 6 },
      { section: 3, heading: '## B', fromLine: 7, toLine: 8 },
    ]);
  });
});

describe('paginate', () => {
  test('every page fits and no text is lost, even a line longer than a page', () => {
    const lines = [{ number: 1, text: 'a'.repeat(500) }, { number: 2, text: 'ñ'.repeat(90) }];

    const pages = paginate(lines, 200);

    expect(pages.every((page) => Buffer.byteLength(page, 'utf8') <= 200)).toBe(true);
    const joined = pages.join('\n').replace(/(^|\n)\d+: /g, '');
    expect(joined.replace(/\n/g, '')).toBe(lines.map((line) => line.text).join(''));
  });
});

describe('documentView', () => {
  const long = ['## A', ...Array.from({ length: 2_000 }, (_, i) => `línea ${i}`), '## B', 'fin'];

  test('a short body comes whole, as before', () => {
    expect(documentView({}, ['uno', 'dos'], {})).toEqual({ fields: {}, body: '1: uno\n2: dos' });
    expect(documentView({}, [''], {})).toEqual({ fields: {}, body: '(empty document)' });
  });

  test('a long body comes with its index and the first page, and the rest can be asked for', () => {
    const first = documentView({}, long, {}) as { sections: unknown[]; pages: number; more: string; body: string };

    expect(first.sections).toHaveLength(2);
    expect(first.pages).toBeGreaterThan(1);
    expect(first.more).toContain('page 2');
    expect(documentView({}, long, { sections: [2] })).toMatchObject({ body: '2002: ## B\n2003: fin', pages: 1 });
    expect(() => documentView({}, long, { sections: [3] })).toThrow(/does not exist/);
    expect(() => documentView({}, long, { page: 99 })).toThrow(/does not exist/);
  });
});

test('a truncated tool output says how to get the rest', () => {
  expect(truncateToolOutput('x'.repeat(100), 10)).toContain('narrower');
});

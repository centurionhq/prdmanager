import { describe, expect, test } from 'vitest';
import { extractQueryTerms } from '../../src/graph/search-terms.js';

describe('extractQueryTerms', () => {
  test('lowercases, drops short tokens and stopwords, and deduplicates', () => {
    expect(extractQueryTerms('The Graph and the graph, with dark mode')).toEqual(['graph', 'dark', 'mode']);
  });

  test('keeps accented letters as part of a term', () => {
    expect(extractQueryTerms('desincronización del código')).toEqual(['desincronización', 'código']);
  });

  test('returns an empty array when only stopwords or short tokens remain', () => {
    expect(extractQueryTerms('the and el la de')).toEqual([]);
  });

  test('caps at 32 distinct terms', () => {
    const text = Array.from({ length: 40 }, (_, i) => `term${i}`).join(' ');
    expect(extractQueryTerms(text)).toHaveLength(32);
  });
});

/** SDD-159 H2: the counters and the cache that bound the preview listener. */
import { describe, expect, test } from 'vitest';
import { createLruCache, createRateWindow } from '../../src/preview/limits.js';

describe('createRateWindow', () => {
  test('counts each key apart and forgets the windows that passed', () => {
    let time = 0;
    const waitFor = createRateWindow({ max: 1, windowMs: 1_000, now: () => time });

    expect([waitFor('a'), waitFor('b'), waitFor('a')]).toEqual([0, 0, 1]);

    time = 1_000;
    expect(waitFor('a')).toBe(0);
  });
});

describe('createLruCache', () => {
  test('lets go of what was used longest ago to stay within its size', () => {
    const cache = createLruCache<string>(4, (value) => value.length);
    cache.set('a', 'aa');
    cache.set('b', 'bb');
    cache.get('a');
    cache.set('c', 'cc');

    expect([cache.get('a'), cache.get('b'), cache.get('c')]).toEqual(['aa', undefined, 'cc']);
  });

  test('keeps nothing bigger than itself, and replaces a key without counting it twice', () => {
    const cache = createLruCache<string>(4, (value) => value.length);
    cache.set('big', 'xxxxx');
    cache.set('a', 'aaaa');
    cache.set('a', 'bbbb');

    expect([cache.get('big'), cache.get('a')]).toEqual([undefined, 'bbbb']);
  });
});

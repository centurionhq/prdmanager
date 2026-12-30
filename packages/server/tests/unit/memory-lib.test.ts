/** SDD-171 (PRD-050): lectura de los contadores de memoria. Un dato ilegible es error, nunca 0. */
import { describe, expect, it } from 'vitest';
import { containerBytes, parseByteValue, parseMemoryStat, parseSmapsRollup } from '../../../../scripts/memory-lib.mjs';

const STAT = 'anon 192032768\nfile 216363008\ninactive_anon 31285248\ninactive_file 112373760\nactive_file 5378048\n';
const ROLLUP = [
  '64fc365ab000-7ffe6dde4000 ---p 00000000 00:00 0                          [rollup]',
  'Rss:                2344 kB',
  'Pss:                 227 kB',
  'Pss_Dirty:           120 kB',
  'Pss_Anon:            120 kB',
  'Swap:                 80 kB',
  'SwapPss:              40 kB',
  '',
].join('\n');

describe('parseByteValue', () => {
  it('lee el número de memory.current', () => {
    expect(parseByteValue('18509824\n', 'memory.current')).toBe(18_509_824);
  });

  it('acepta un 0 real', () => {
    expect(parseByteValue('0\n', 'memory.swap.current')).toBe(0);
  });

  it.each(['', '\n', 'max', '-1', '12abc', '1.5'])('rechaza %j y nombra el dato', (text) => {
    expect(() => parseByteValue(text, 'memory.current')).toThrow(/memory\.current/);
  });
});

describe('parseMemoryStat', () => {
  it('toma inactive_file, no inactive_anon', () => {
    expect(parseMemoryStat(STAT)).toEqual({ inactiveFile: 112_373_760 });
  });

  it('es error si falta inactive_file', () => {
    expect(() => parseMemoryStat('anon 1\nfile 2\n')).toThrow(/inactive_file/);
  });
});

describe('containerBytes', () => {
  it('resta la caché recuperable y suma el swap', () => {
    expect(containerBytes({ current: '300000000\n', stat: STAT, swap: '1000\n' })).toBe(300_000_000 - 112_373_760 + 1000);
  });

  it('es error si la resta da negativa', () => {
    expect(() => containerBytes({ current: '10\n', stat: STAT, swap: '0\n' })).toThrow(/negativ/);
  });

  it('es error si falta el swap', () => {
    expect(() => containerBytes({ current: '300000000', stat: STAT, swap: '' })).toThrow(/memory\.swap\.current/);
  });
});

describe('parseSmapsRollup', () => {
  it('suma Pss y SwapPss en bytes', () => {
    expect(parseSmapsRollup(ROLLUP)).toBe((227 + 40) * 1024);
  });

  it.each(['Pss', 'SwapPss'])('es error si falta %s', (field) => {
    const text = ROLLUP.split('\n').filter((line) => !line.startsWith(`${field}:`)).join('\n');
    expect(() => parseSmapsRollup(text)).toThrow(new RegExp(field));
  });
});

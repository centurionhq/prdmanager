/**
 * A scroll container has to be the containing block of what it scrolls. An absolutely positioned descendant
 * (every visually hidden label) with no positioned ancestor is laid out against the document instead: the
 * container does not clip it, so deep inside a long list it stretches the page into a huge empty area.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = resolve(import.meta.dirname, '../../src');

/** Selectors of the sheet that scroll and that no rule of the same sheet positions. */
function unpositionedScrollers(source: string): string[] {
  const scrolls = new Set<string>();
  const positioned = new Set<string>();
  for (const [, selectors, body] of source.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
    for (const selector of selectors!.split(',').map((part) => part.trim())) {
      if (/(^|[;\s])overflow(-[xy])?\s*:[^;]*\b(auto|scroll)\b/.test(body!)) scrolls.add(selector);
      if (/(^|[;\s])position\s*:\s*(relative|absolute|fixed|sticky)\b/.test(body!)) positioned.add(selector);
    }
  }
  return [...scrolls].filter((selector) => !positioned.has(selector));
}

describe('every scroll container contains its absolutely positioned descendants', () => {
  const sheets = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.css'))
    .map((name) => join(SRC, name));

  it('no rule scrolls without a position', () => {
    const offenders = sheets.flatMap((sheet) => unpositionedScrollers(readFileSync(sheet, 'utf8')).map((selector) => `${relative(SRC, sheet)}: ${selector}`));
    expect(offenders).toEqual([]);
  });

  it('detects the failure it exists for', () => {
    expect(unpositionedScrollers('.a { overflow-y: auto; } @media (max-width: 767px) { .b { overflow: scroll; } }')).toEqual(['.a', '.b']);
    expect(unpositionedScrollers('.a { position: relative; overflow: auto; } .b { overflow: hidden; } .c { overflow-wrap: anywhere; }')).toEqual([]);
  });
});

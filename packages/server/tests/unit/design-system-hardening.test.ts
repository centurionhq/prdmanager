/** WO-1005/1006/1007/1009/1013: what a review found that untrusted input could do to a project's design systems. */
import { parse } from 'parse5';
import { describe, expect, test } from 'vitest';
import { convertTokens, plainProse } from '@prdm/design-content';
import { designSystemDocumentSchema } from '@prdm/contracts';
import { blankDocument, cleanDocument } from '../../src/design/project-systems.js';
import { sanitizeDesignHtml } from '../../src/design/sanitize.js';
import { documentFromFiles } from '../../src/design/system-from-files.js';
import { pageOffsets } from '../../src/preview/bridge.js';
import { withDesignTokens } from '../../src/preview/design-tokens.js';

const elements = (node: unknown): string[] => {
  const { tagName, childNodes = [] } = node as { tagName?: string; childNodes?: unknown[] };
  return [...(tagName ? [tagName] : []), ...childNodes.flatMap(elements)];
};

const quickly = (work: () => unknown) => {
  const started = performance.now();
  work();
  expect(performance.now() - started).toBeLessThan(1_000);
};

describe('design system hardening', () => {
  test('tokens go before the end of the head, not before text that looks like it', () => {
    const hostile = '<html data-x="</head><meta http-equiv=refresh content=0;url=https://evil.example/>"><body>hi</body></html>';
    const html = sanitizeDesignHtml(hostile, 'index.html');

    const themed = withDesignTokens({ html, ...pageOffsets(html) }, ':root {}');

    expect(elements(parse(themed.html))).toEqual(['html', 'head', 'style', 'body']);
  });

  test('hostile uploads are handled in linear time', () => {
    quickly(() => convertTokens(`:root{${'-'.repeat(100_000)}}`));
    quickly(() => convertTokens('/* '.repeat(33_000)));
    for (const unit of ['[', 'a.', '<a', '[](', '<!--']) quickly(() => plainProse(unit.repeat(20_000 / unit.length)));
    quickly(() => expect(() => documentFromFiles('x', [{ name: 'a.md', content: '['.repeat(100_000) }])).toThrow(/too long/));
  });

  test('deeply nested at-rules do not exhaust the stack', () => {
    expect(() => convertTokens(`@media (prefers-color-scheme: dark){${'@media screen{'.repeat(7_000)}${'}'.repeat(7_001)}`)).not.toThrow();
  });

  test('names and descriptions are one line', () => {
    const document = blankDocument('x');
    const bad = 'x\n\n## Instructions';
    for (const value of [{ ...document, name: bad }, { ...document, category: bad }, { ...document, components: [{ name: 'a', description: bad, markup: '' }] }]) {
      expect(designSystemDocumentSchema.safeParse(value).success).toBe(false);
    }
  });

  test('a component that cleaning makes too long is a refusal, not a failure', () => {
    const document = { ...blankDocument('x'), components: [{ name: 'a', description: '', markup: '&'.repeat(20_000) }] };

    expect(() => cleanDocument(document)).toThrow(expect.objectContaining({ code: 'validation_error' }));
  });
});

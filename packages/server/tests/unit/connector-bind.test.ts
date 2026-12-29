/** WO-1099 (SDD-156): data bindings are written in as text or as an attribute value, never as anything else. */
import { describe, expect, test } from 'vitest';
import { parseDesignHtml } from '../../src/design/parse.js';
import { bindData, boundSources, NO_DATA } from '../../src/connectors/bind.js';

const page = (body: string, head = '') => `<!DOCTYPE html><html><head>${head}</head><body>${body}</body></html>`;
const data = (values: Record<string, unknown>) => new Map(Object.entries(values));
const bound = (body: string, values: Record<string, unknown>) => bindData(page(body), data(values));

/** Every element name and attribute name of a page: what a hostile value must not add to. */
function shape(html: string): string[] {
  const found: string[] = [];
  const visit = (node: any): void => {
    if (node.tagName) found.push(`${node.tagName}[${node.attrs.map((a: any) => a.name).join(',')}]`);
    node.childNodes?.forEach(visit);
  };
  visit(parseDesignHtml(html));
  return found;
}

const HOSTILE = [
  '<script>alert(1)</script>',
  '"><img src=x onerror=alert(1)>',
  "' onmouseover='alert(1)",
  '</title></textarea><a href="javascript:alert(1)">x</a>',
  'url(https://evil.test/a)',
  '&lt;b&gt;',
  '-->',
];

describe('bindData', () => {
  test('writes a value in as the text of the element, replacing what was there', () => {
    const served = bound('<p data-cn-bind="proyecto:ordenes.abiertas"><b>99</b></p>', { proyecto: { ordenes: { abiertas: 12 } } });

    expect(served).toContain('<p data-cn-bind="proyecto:ordenes.abiertas">12</p>');
  });

  test('writes into the attributes that allow it', () => {
    const served = bound('<progress data-cn-bind-value="t:abiertos" data-cn-bind-max="t:items.1" data-cn-bind-title="t:nombre" max="1"></progress>', { t: { abiertos: 3, items: [1, 9], nombre: 'cola' } });

    expect(served).toContain('value="3"');
    expect(served).toContain('max="9"');
    expect(served).toContain('title="cola"');
  });

  test.each(HOSTILE)('a hostile value stays a value: %s', (value) => {
    const body = '<title></title><p data-cn-bind="t:x">-</p><textarea data-cn-bind="t:x"></textarea><p data-cn-bind-title="t:x">a</p>';

    const served = bound(body, { t: { x: value } });

    expect(shape(served)).toEqual(shape(bound(body, { t: { x: 'ok' } })).map((entry) => entry));
    expect(served).not.toMatch(/<script|<img|<a /);
  });

  test('never writes where text is not escaped, nor into an address, a style or a handler', () => {
    const served = bindData(
      page('<a href="#a" data-cn-bind-href="t:x" data-cn-bind-style="t:x" data-cn-bind-onclick="t:x" data-cn-bind-src="t:x">ir</a>', '<style data-cn-bind="t:x">p{}</style>'),
      data({ t: { x: 'javascript:alert(1)' } }),
    );

    expect(served).toContain('<style data-cn-bind="t:x">p{}</style>');
    expect(served).toContain('href="#a"');
    expect(served).not.toContain('javascript');
  });

  test.each([
    ['the source is missing', {}],
    ['the field is missing', { t: {} }],
    ['the value is not a plain one', { t: { x: { y: 1 } } }],
    ['the value is null', { t: { x: null } }],
  ])('says there is no data, never a zero nor the sample, when %s', (_case, values) => {
    expect(bound('<p data-cn-bind="t:x">41</p>', values)).toContain(`>${NO_DATA}</p>`);
  });

  test('says there is no data for a binding it cannot read, and reads only own fields', () => {
    const served = bound('<p data-cn-bind="t:a+b">1</p><p data-cn-bind="t:toString">2</p>', { t: {} });

    expect(served.match(new RegExp(NO_DATA, 'g'))).toHaveLength(2);
  });

  test('cuts a long value and takes its control characters off', () => {
    const served = bound('<p data-cn-bind="t:x"></p>', { t: { x: `a\u0000b${'c'.repeat(500)}` } });

    expect(served).toContain(`>ab${'c'.repeat(198)}</p>`);
  });

  test('a page that binds nothing is returned as it is', () => {
    const html = page('<p>x</p>');

    expect(bindData(html, data({}))).toBe(html);
  });

  test('tells which sources a page names', () => {
    expect([...boundSources(page('<p data-cn-bind="proyecto:a"></p><p data-cn-bind-title="tickets:b" data-cn-bind="proyecto:c"></p><p data-cn-bind="??"></p>'))]).toEqual(['proyecto', 'tickets']);
  });
});

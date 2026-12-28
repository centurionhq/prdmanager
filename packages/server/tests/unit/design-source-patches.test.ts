/**
 * Editing a design by element id (PRD-046 R9, SDD-142, WO-948): every change is spliced into the source, which
 * is otherwise left as it was, and refused when the source would not come out meaning exactly that change.
 */
import { designPatchSchema, type DesignPatchOperation } from '@prdm/contracts';
import { describe, expect, test } from 'vitest';
import { applySourcePatch, SourcePatchError } from '../../src/design/source-patches.js';

const page = (body: string): string => `<!doctype html>\n<html>\n<head>\n  <title>t</title>\n</head>\n<body data-cn-id="cuerpo">\n${body}\n</body>\n</html>\n`;

const SOURCE = page(`  <!-- cabecera -->
  <h1 data-cn-id="titulo"   class='grande'>Ventas  </h1>
  <a data-cn-id="enlace" href="#"><svg viewBox="0 0 1 1"><path d="M0 0"/></svg> Ir </a>
  <img data-cn-id="foto" src="a.svg" alt="antes">
  <p data-cn-id="rico">uno <b data-cn-id="negrita">dos</b></p>
  <ul data-cn-id="lista">
    <li data-cn-id="li1">a
    <li data-cn-id="li2">b
  </ul>`);

const apply = (patch: DesignPatchOperation, source = SOURCE): string => applySourcePatch(source, patch);

/** The code of the refusal. */
function refused(patch: DesignPatchOperation, source = SOURCE): string {
  try {
    applySourcePatch(source, patch);
  } catch (error: unknown) {
    if (error instanceof SourcePatchError) return error.code;
    throw error;
  }
  return 'applied';
}

/** Only `from` changes, into `to`: the rest of the source is byte for byte the same. */
function expectOnly(result: string, from: string, to: string, source = SOURCE): void {
  expect(source).toContain(from);
  expect(result).toBe(source.replace(from, () => to));
}

describe('set-text', () => {
  test('replaces the text and keeps the spacing around it', () => {
    expectOnly(apply({ kind: 'set-text', id: 'titulo', value: 'Ventas <netas> & "más" $&' }), '>Ventas  </h1>', '>Ventas &lt;netas&gt; &amp; "más" $&amp;  </h1>');
  });

  test('edits the only piece of text of an element that also has a drawing', () => {
    expectOnly(apply({ kind: 'set-text', id: 'enlace', value: 'Seguir' }), '</svg> Ir </a>', '</svg> Seguir </a>');
  });

  test('writes into an empty element', () => {
    const source = page('<p data-cn-id="vacio"></p>');

    expectOnly(apply({ kind: 'set-text', id: 'vacio', value: 'hola' }, source), '></p>', '>hola</p>', source);
  });

  test('refuses text spread over nested markup', () => {
    expect(refused({ kind: 'set-text', id: 'rico', value: 'x' })).toBe('nested_markup');
  });

  test('refuses to write into a stylesheet or a drawing', () => {
    expect(refused({ kind: 'set-text', id: 'h', value: 'x' }, page('<svg data-cn-id="h"></svg>'))).toBe('wrong_element');
  });
});

describe('set-link and set-image', () => {
  test('sets where a link goes, inside the design only, and its label', () => {
    const result = apply({ kind: 'set-link', id: 'enlace', href: 'detalle.html', text: 'Detalle' });

    expectOnly(result, 'href="#"><svg viewBox="0 0 1 1"><path d="M0 0"/></svg> Ir </a>', 'href="detalle.html"><svg viewBox="0 0 1 1"><path d="M0 0"/></svg> Detalle </a>');
  });

  test('sets an image and its alternative text', () => {
    expectOnly(apply({ kind: 'set-image', id: 'foto', src: 'data:image/png;base64,AAAA', alt: 'un "gráfico"' }), 'src="a.svg" alt="antes"', 'src="data:image/png;base64,AAAA" alt="un &quot;gráfico&quot;"');
  });

  test.each(['javascript:alert(1)', 'https://fuera.test/x', '//fuera.test', '/api/tokens', 'java\tscript:alert(1)', '\\\\fuera.test', ' data:text/html,x'])('refuses to point at %j', (url) => {
    expect(refused({ kind: 'set-link', id: 'enlace', href: url })).toBe('invalid_value');
    expect(refused({ kind: 'set-image', id: 'foto', src: url, alt: '' })).toBe('invalid_value');
  });

  test('refuses an element of another kind', () => {
    expect(refused({ kind: 'set-link', id: 'titulo', href: '#' })).toBe('wrong_element');
    expect(refused({ kind: 'set-image', id: 'titulo', src: 'a.svg', alt: '' })).toBe('wrong_element');
  });
});

describe('set-style', () => {
  test('adds, changes and removes inline declarations', () => {
    const source = page(`<p data-cn-id="p" style='color: red; font-family: "A;B", serif; margin:0'>x</p>`);

    const result = apply({ kind: 'set-style', id: 'p', styles: { color: 'var(--accent)', margin: '', 'padding-top': '8px' } }, source);

    expectOnly(result, `style='color: red; font-family: "A;B", serif; margin:0'`, 'style="color: var(--accent); font-family: &quot;A;B&quot;, serif; padding-top: 8px"', source);
  });

  test('removes the attribute when nothing is left, and adds it when there was none', () => {
    const styled = apply({ kind: 'set-style', id: 'foto', styles: { width: '10px' } });

    expectOnly(styled, 'alt="antes">', 'alt="antes" style="width: 10px">');
    expect(apply({ kind: 'set-style', id: 'foto', styles: { width: '' } }, styled)).toBe(SOURCE);
  });

  test.each(['red; position: fixed', 'url(https://fuera.test/x)', 'u\\72l(x)', '"sin cerrar', 'calc(1px', 'red /* x', 'expression(alert(1))', '</style>', 'a{b}'])('refuses the value %j', (value) => {
    expect(refused({ kind: 'set-style', id: 'foto', styles: { color: value } })).toBe('invalid_value');
  });
});

describe('set-attributes', () => {
  test('sets and removes plain attributes, keeping the others', () => {
    const result = apply({ kind: 'set-attributes', id: 'titulo', attributes: { title: 'a<b', class: null, 'data-rol': 'principal' } });

    expectOnly(result, `   class='grande'>`, ' title="a&lt;b" data-rol="principal">');
  });

  test('a repeated attribute cannot come back when the first one goes', () => {
    const source = page('<p data-cn-id="p" title="uno" title="dos">x</p>');

    expect(apply({ kind: 'set-attributes', id: 'p', attributes: { title: null } }, source)).not.toContain('title=');
  });

  test.each(['onclick', 'ONLOAD', 'data-cn-id', 'data-cn-href', 'href', 'src', 'srcset', 'style', 'action', 'formaction', 'nonce', 'http-equiv', 'a b', 'x="', 'xmlns'])('refuses the attribute %j', (name) => {
    expect(refused({ kind: 'set-attributes', id: 'titulo', attributes: { [name]: 'x' } })).toBe('invalid_attribute');
  });
});

describe('remove', () => {
  test('takes the element and its line away', () => {
    expectOnly(apply({ kind: 'remove', id: 'foto' }), '  <img data-cn-id="foto" src="a.svg" alt="antes">\n', '');
  });

  test('takes an element the source never closes, and only it', () => {
    const result = apply({ kind: 'remove', id: 'li1' });

    expect(result).not.toContain('li1');
    expect(result).toContain('<li data-cn-id="li2">b\n  </ul>');
  });

  test('refuses the body and the last element shown', () => {
    expect(refused({ kind: 'remove', id: 'cuerpo' })).toBe('root_element');
    expect(refused({ kind: 'remove', id: 'solo' }, page('<p data-cn-id="solo">x</p>'))).toBe('last_element');
  });
});

describe('move', () => {
  const order = (html: string): string[] => [...html.matchAll(/data-cn-id="([^"]+)"/g)].map((match) => match[1]!);

  test('moves an element before, after and inside another', () => {
    expect(order(apply({ kind: 'move', id: 'foto', targetId: 'titulo', position: 'before' }))).toEqual(['cuerpo', 'foto', 'titulo', 'enlace', 'rico', 'negrita', 'lista', 'li1', 'li2']);
    expect(order(apply({ kind: 'move', id: 'titulo', targetId: 'rico', position: 'after' }))).toEqual(['cuerpo', 'enlace', 'foto', 'rico', 'negrita', 'titulo', 'lista', 'li1', 'li2']);
    expect(order(apply({ kind: 'move', id: 'foto', targetId: 'rico', position: 'inside' }))).toEqual(['cuerpo', 'titulo', 'enlace', 'rico', 'negrita', 'foto', 'lista', 'li1', 'li2']);
  });

  test('closes what the source left open, so that nothing falls inside it', () => {
    const result = apply({ kind: 'move', id: 'li1', targetId: 'li2', position: 'after' });

    expect(order(result).slice(-2)).toEqual(['li2', 'li1']);
    expect(result).toContain('</li>');
  });

  test('refuses to move into itself, to move the body or to leave it', () => {
    expect(refused({ kind: 'move', id: 'rico', targetId: 'negrita', position: 'inside' })).toBe('invalid_target');
    expect(refused({ kind: 'move', id: 'rico', targetId: 'rico', position: 'after' })).toBe('invalid_target');
    expect(refused({ kind: 'move', id: 'cuerpo', targetId: 'rico', position: 'inside' })).toBe('root_element');
    expect(refused({ kind: 'move', id: 'rico', targetId: 'cuerpo', position: 'before' })).toBe('invalid_target');
    expect(refused({ kind: 'move', id: 'rico', targetId: 'foto', position: 'inside' })).toBe('invalid_target');
  });
});

describe('never corrupting the source', () => {
  test('refuses a change the parser would read differently from what was asked', () => {
    // A row only exists inside a table: moved out, the parser would drop it.
    const source = page('<table data-cn-id="t"><tbody><tr data-cn-id="fila"><td data-cn-id="c">x</td></tr></tbody></table><p data-cn-id="p">y</p>');

    expect(refused({ kind: 'move', id: 'fila', targetId: 'p', position: 'after' }, source)).toBe('unsafe_source');
  });

  test('refuses an id that is not there, or that is there twice', () => {
    expect(refused({ kind: 'remove', id: 'nada' })).toBe('element_not_found');
    expect(refused({ kind: 'remove', id: 'x' }, page('<p data-cn-id="x">1</p><p data-cn-id="x">2</p>'))).toBe('ambiguous_id');
  });

  test('keeps CRLF lines, a byte order mark and characters outside the basic plane', () => {
    const source = `\uFEFF${page('<p data-cn-id="e">😀</p>\n<p data-cn-id="p">uno</p>').replaceAll('\n', '\r\n')}`;

    expectOnly(apply({ kind: 'set-text', id: 'p', value: 'dos' }, source), '>uno<', '>dos<', source);
  });
});

describe('designPatchSchema', () => {
  test('is closed: no other operation, no other field, bounded values', () => {
    expect(designPatchSchema.safeParse({ kind: 'set-text', id: 'a', value: 'x' }).success).toBe(true);
    expect(designPatchSchema.safeParse({ kind: 'set-outer-html', id: 'a', html: '<p>' }).success).toBe(false);
    expect(designPatchSchema.safeParse({ kind: 'remove', id: 'a', extra: 1 }).success).toBe(false);
    expect(designPatchSchema.safeParse({ kind: 'remove', id: 'a"]' }).success).toBe(false);
    expect(designPatchSchema.safeParse({ kind: 'set-text', id: 'a', value: 'x'.repeat(100_001) }).success).toBe(false);
  });
});

describe('changes that would be lost silently', () => {
  test.each(['pre', 'textarea'])('keeps a leading newline written into a <%s>', (tag) => {
    const result = apply({ kind: 'set-text', id: 'a', value: '\nabc' }, page(`<${tag} data-cn-id="a">x</${tag}>`));

    expect(result).toContain(`<${tag} data-cn-id="a">\n\nabc</${tag}>`);
  });

  test.each(["font-family: 'x", 'width: calc(1px', 'color: red /* x'])('refuses to restyle over the open declaration %j', (style) => {
    expect(refused({ kind: 'set-style', id: 'a', styles: { color: 'red' } }, page(`<p data-cn-id="a" style="${style}">x</p>`))).toBe('unsafe_source');
  });
});

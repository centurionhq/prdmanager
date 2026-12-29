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

describe('replace-element (SDD-161, WO-1144)', () => {
  const BOX = page(`  <main data-cn-id="main">
    <!-- antes -->
    <div data-cn-id="caja" class="x"><span data-cn-id="dentro">hola</span></div>
    <p data-cn-id="otro">queda</p>
  </main>`);
  const WAS = '<div data-cn-id="caja" class="x"><span data-cn-id="dentro">hola</span></div>';
  const replace = (html: string, id = 'caja', source = BOX) => apply({ kind: 'replace-element', id, html }, source);
  const no = (html: string, id = 'caja', source = BOX) => refused({ kind: 'replace-element', id, html }, source);
  const idOf = (html: string, tag: string) => new RegExp(`<${tag} [^>]*data-cn-id="([^"]+)"`).exec(html)?.[1];

  test('puts the new element in its place, with its id, and leaves the rest byte for byte', () => {
    expectOnly(replace('<section class="y">listo</section>'), WAS, '<section data-cn-id="caja" class="y">listo</section>', BOX);
  });

  test('gives new children their own ids and lets the ones it already had keep theirs', () => {
    const result = replace('<div data-cn-id="caja"><span data-cn-id="dentro">hola</span><button type="button">Guardar</button></div>');

    expect(result).toContain('<span data-cn-id="dentro">hola</span>');
    expect(idOf(result, 'button')).toMatch(/^cn-/);
    expect(result).toContain('<p data-cn-id="otro">queda</p>');
  });

  test('does not let a child take the id of an element outside it, or repeat one', () => {
    const result = replace('<div><i data-cn-id="otro">a</i><b data-cn-id="dentro">b</b><u data-cn-id="dentro">c</u><em data-cn-id="caja">d</em></div>');

    expect(idOf(result, 'i')).toMatch(/^cn-/);
    expect(idOf(result, 'b')).toBe('dentro');
    expect(idOf(result, 'u')).toMatch(/^cn-/);
    expect(idOf(result, 'em')).toMatch(/^cn-/);
  });

  test('accepts links and images inside the design, drawings and safe styles', () => {
    const html =
      '<div style="color: var(--accent); padding: 2px"><a href="detalle.html">Ver</a><a href="#fin">Fin</a><img src="img/a.svg" alt=""><svg viewBox="0 0 1 1"><path d="M0 0" fill="url(#g)"></path></svg></div>';

    expect(replace(html)).toContain('href="detalle.html"');
  });

  test('replaces an item of a list that was never closed', () => {
    expect(replace('<li>z</li>', 'li1', SOURCE)).toContain('<li data-cn-id="li1">z</li>');
  });

  test.each([
    '<div><script>alert(1)</script></div>',
    '<script>alert(1)</script>',
    '<div onclick="alert(1)">x</div>',
    '<div><img src="a.svg" onerror="alert(1)"></div>',
    '<div><a href="https://evil.example">x</a></div>',
    '<div><a href="javascript:alert(1)">x</a></div>',
    '<div><a href="//evil.example">x</a></div>',
    '<div><img src="https://evil.example/a.png"></div>',
    '<div><img srcset="//evil.example/a.png 2x"></div>',
    '<div style="background: url(https://evil.example/a)">x</div>',
    '<div style="color: red; @import &quot;x&quot;">x</div>',
    '<div><style>body{display:none}</style></div>',
    '<div><link rel="stylesheet" href="a.css"></div>',
    '<div><meta http-equiv="refresh" content="0"></div>',
    '<div><iframe src="a.html"></iframe></div>',
    '<div><object data="a.svg"></object></div>',
    '<div><template><b>x</b></template></div>',
    '<form action="https://evil.example"><button>x</button></form>',
    '<div><button formaction="x.html">x</button></div>',
    '<div><svg><a href="https://evil.example"><text>x</text></a></svg></div>',
    '<div><svg><path fill="url(//evil.example/x)"></path></svg></div>',
    '<div><svg><use xlink:href="https://evil.example/s.svg#a"></use></svg></div>',
    '<div><math><mi>x</mi></math></div>',
    '<div data-cn-href="otra.html">x</div>',
    '<div><!-- nota --></div>',
    '<div></div><div></div>',
    'texto suelto',
    '<div></div> y algo más',
    '<div data-cn-id="otro">x</div>',
    '<body>x</body>',
    '<html><body><p>x</p></body></html>',
  ])('refuses %s and changes nothing', (html) => {
    expect(no(html)).not.toBe('applied');
  });

  test('refuses to replace the body, or with something the page would read differently', () => {
    expect(no('<div>x</div>', 'cuerpo')).toBe('root_element');
    expect(no(`<div>${'<div>'.repeat(600)}</div>`)).toBe('too_complex');
  });
});

describe('set-rich-text (SDD-163, WO-1169)', () => {
  const RICH = page(`  <p data-cn-id="rico" class="x">uno <b data-cn-id="n">dos</b> <span style="color: red">tres</span> <a href="#fin">cuatro</a><br>cinco</p>
  <p data-cn-id="otro">queda   igual</p>`);
  const write = (runs: Extract<DesignPatchOperation, { kind: 'set-rich-text' }>['runs'], id = 'rico', source = RICH) => apply({ kind: 'set-rich-text', id, runs }, source);
  const no = (id: string, source: string, runs: Extract<DesignPatchOperation, { kind: 'set-rich-text' }>['runs'] = [{ text: 'x' }]) => refused({ kind: 'set-rich-text', id, runs }, source);
  const inner = (result: string) => /data-cn-id="rico" class="x">([\s\S]*?)<\/p>/.exec(result)![1];

  test('writes a text that already has format again, leaving the rest byte for byte', () => {
    const result = write([{ text: 'Uno ' }, { text: 'dos', bold: true, italic: true, underline: true }, { text: '\nfin', color: 'var(--accent)' }]);

    expect(inner(result)).toBe('Uno <b><i><u>dos</u></i></b><span style="color: var(--accent)"><br>fin</span>');
    expect(result.replace(inner(result)!, '')).toBe(RICH.replace(inner(RICH)!, ''));
  });

  test('can be applied over what it wrote', () => {
    const once = write([{ text: 'a ', bold: true }, { text: 'b', href: 'otra.html' }]);

    expect(inner(write([{ text: 'c', italic: true }], 'rico', once))).toBe('<i>c</i>');
  });

  test('escapes the text and the addresses, and keeps one link over stretches of one destination', () => {
    const result = write([{ text: '<script>&"', href: 'a.html?x="' }, { text: 'más', href: 'a.html?x="', bold: true }]);

    expect(inner(result)).toBe('<a href="a.html?x=&quot;">&lt;script&gt;&amp;"<b>más</b></a>');
  });

  test.each([
    ['a child with a class', '<p data-cn-id="p">a <b class="k">b</b></p>'],
    ['a child that is not format', '<p data-cn-id="p">a <img src="a.svg" alt=""></p>'],
    ['a span with more than a color', '<p data-cn-id="p"><span style="color: red; margin: 1px">b</span></p>'],
    ['a link that leaves the design', '<p data-cn-id="p"><a href="https://evil.example">b</a></p>'],
    ['a comment inside', '<p data-cn-id="p">a<!-- nota --></p>'],
  ])('refuses to flatten %s', (_name, html) => {
    expect(no('p', page(html))).toBe('nested_markup');
  });

  test('refuses where there is no text to format, an outside destination or a link inside a link', () => {
    expect(no('foto', SOURCE)).toBe('wrong_element');
    expect(no('lista', SOURCE)).not.toBe('applied');
    expect(no('cuerpo', SOURCE)).not.toBe('applied');
    expect(refused({ kind: 'set-rich-text', id: 'rico', runs: [{ text: 'x', href: 'https://evil.example' }] }, RICH)).toBe('invalid_value');
    expect(no('enlace', page('<a data-cn-id="enlace" href="#">x</a>'), [{ text: 'x', href: '#fin' }])).toBe('invalid_value');
  });
});

describe('set-block (SDD-163, WO-1170)', () => {
  const BLOCK = page(`  <p data-cn-id="bloque" class="x">uno <b data-cn-id="n">dos</b><br>tres</p>
  <p data-cn-id="otro">queda   igual</p>`);
  const set = (block: 'p' | 'h1' | 'h2' | 'h3' | 'h4' | 'ul' | 'ol', source = BLOCK, id = 'bloque') => apply({ kind: 'set-block', id, block }, source);
  const element = (result: string) => /<(\w+) data-cn-id="bloque"[\s\S]*?<\/\1>/.exec(result)![0];

  test('changes between paragraph and titles keeping the content byte for byte', () => {
    expect(element(set('h2'))).toBe('<h2 data-cn-id="bloque" class="x">uno <b data-cn-id="n">dos</b><br>tres</h2>');
    expect(set('p', set('h2'))).toBe(BLOCK);
  });

  test('makes a list of its lines, and a block of the list again, losing no text nor format', () => {
    const list = set('ul');

    expect(element(list)).toBe('<ul data-cn-id="bloque" class="x"><li>uno <b data-cn-id="n">dos</b></li><li>tres</li></ul>');
    expect(element(set('ol', list))).toBe('<ol data-cn-id="bloque" class="x"><li>uno <b data-cn-id="n">dos</b></li><li>tres</li></ol>');
    expect(set('p', list)).toBe(BLOCK);
    expect(list).toContain('<p data-cn-id="otro">queda   igual</p>');
  });

  test('reads a list written over several lines, with items never closed', () => {
    const source = page('<ul data-cn-id="bloque">\n    <li data-cn-id="a">uno\n    <li data-cn-id="b">dos\n  </ul>');

    expect(element(set('p', source))).toBe('<p data-cn-id="bloque">uno<br>dos</p>');
  });

  test.each([
    ['an item with its own class', '<ul data-cn-id="bloque"><li class="k">a</li></ul>'],
    ['a list inside an item', '<ul data-cn-id="bloque"><li>a<ul><li>b</li></ul></li></ul>'],
    ['a list with something between its items', '<ul data-cn-id="bloque"><li>a</li><!-- x --></ul>'],
  ])('refuses %s, which a paragraph would lose', (_name, html) => {
    expect(refused({ kind: 'set-block', id: 'bloque', block: 'p' }, page(html))).toBe('nested_markup');
  });

  test('refuses what is not a block of text, or a place where the new one cannot be', () => {
    expect(refused({ kind: 'set-block', id: 'bloque', block: 'p' }, page('<div data-cn-id="bloque">x</div>'))).toBe('wrong_element');
    expect(refused({ kind: 'set-block', id: 'bloque', block: 'ul' }, page('<p data-cn-id="bloque"><button type="button">x</button></p>'))).toBe('nested_markup');
    expect(refused({ kind: 'set-block', id: 'bloque', block: 'ul' }, page('<button><h2 data-cn-id="bloque"><table></table></h2></button>'))).not.toBe('applied');
  });
});

describe('paint that could leave the design (SDD-161, WO-1144)', () => {
  const ART = page('  <div data-cn-id="caja"><svg data-cn-id="art" viewBox="0 0 1 1"></svg></div>');

  test.each([
    'fill="ur\\l(https://evil.example/x.svg#a)"',
    'mask="image-set(\'https://evil.example/x.png\' 1x)"',
    'filter="src(//evil.example/x)"',
  ])('refuses %s in a drawing', (attribute) => {
    expect(refused({ kind: 'replace-element', id: 'caja', html: `<div><svg><rect ${attribute}></rect></svg></div>` }, ART)).toBe('invalid_value');
    const [name, value] = [attribute.slice(0, attribute.indexOf('=')), attribute.slice(attribute.indexOf('"') + 1, -1)];
    expect(refused({ kind: 'set-attributes', id: 'art', attributes: { [name]: value } }, ART)).toBe('invalid_value');
  });

  test('keeps a backslash in what is only text', () => {
    expect(refused({ kind: 'set-attributes', id: 'caja', attributes: { title: 'C:\\usuarios' } }, ART)).toBe('applied');
  });
});

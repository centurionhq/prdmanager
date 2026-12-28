/** WO-1161 — the shared styles of a design: its CSS custom properties, listed and replaced in place. */
import { describe, expect, test } from 'vitest';
import { listDesignVariables, replaceDesignVariables, DesignVariableError } from '../../src/design/tokens.js';

const screen = (style: string, body = '') => `<!doctype html>\n<html><head><style>${style}</style></head><body>${body}</body></html>\n`;
const file = (path: string, content: string) => ({ path, content });
const set = (content: string, name: string, value: string, path = 'a.css') => replaceDesignVariables([file(path, content)], [{ name, value }]);
const after = (content: string, name: string, value: string, path = 'a.css') => set(content, name, value, path).files[0]?.content;

describe('listing the variables of a design', () => {
  test('finds them in stylesheets and style blocks, with every value and the screens that show them', () => {
    const files = [
      file('theme.css', ':root { --accent: #0055ff; --gap: 8px }'),
      file('index.html', `<!doctype html><html><head><link rel="stylesheet" href="theme.css"></head><body></body></html>`),
      file('pages/login.html', screen(':root{--accent:#ff0000}')),
      file('about.html', screen('p{color:red}')),
    ];

    expect(listDesignVariables(files).variables).toEqual([
      { name: '--accent', values: ['#0055ff', '#ff0000'], screens: ['index.html', 'pages/login.html'] },
      { name: '--gap', values: ['8px'], screens: ['index.html'] },
    ]);
  });

  test('reads only declarations', () => {
    const css = [
      '/* --commented: 1px; */',
      '.a::after { content: "--quoted: 2px;"; width: var(--used, 3px) }',
      '@supports (--in-condition: 4px) { .b { --real: 5px } }',
      '.c:hover { background: url(x;--inurl:6px) }',
      '--top-level: 7px;',
    ].join('\n');

    expect(listDesignVariables([file('a.css', css)]).variables.map((variable) => variable.name)).toEqual(['--real']);
  });

  test('a <style> inside a comment or an attribute is not one', () => {
    const content = screen(':root{--a:1px}', '<!-- <style>:root{--b:2px}</style> --><div title="<style>:root{--c:3px}</style>">:root{--d:4px}</div>');
    expect(listDesignVariables([file('index.html', content)]).variables.map((variable) => variable.name)).toEqual(['--a']);
  });
});

describe('replacing variables', () => {
  test('changes the value and leaves every other byte', () => {
    const css = '/* brand */\r\n:root {\r\n  --accent :  #0055FF /* azul */ !important ;\r\n  --accent-2: #0055FF;\r\n}\r\n.a { color: var(--accent, #0055FF) }\r\n';
    expect(after(css, '--accent', '#ff0066')).toBe(css.replace('  #0055FF /* azul */', '  #ff0066 /* azul */'));
  });

  test('changes style blocks of screens and nothing else of the screen', () => {
    const content = screen('\r\n:root{--accent:red}\r\n', '<p style="--accent: red">--accent: red</p>');
    expect(after(content, '--accent', 'blue', 'index.html')).toBe(content.replace('{--accent:red}', '{--accent:blue}'));
  });

  test('gives every declaration the new value and says which ones there were', () => {
    const result = replaceDesignVariables(
      [file('index.html', screen(':root{--accent:#111111}@media (max-width:1px){:root{--accent:#222222}}')), file('b.html', screen(':root{--accent:#333333}'))],
      [{ name: '--accent', value: '#000000' }],
    );

    expect(result.files.map((changed) => changed.path)).toEqual(['index.html', 'b.html']);
    expect(result.variables).toEqual([{ name: '--accent', value: '#000000', previous: ['#111111', '#222222', '#333333'] }]);
    expect(result.screens).toEqual(['b.html', 'index.html']);
  });

  test('counts where the previous value is written out', () => {
    const files = [
      file('a.css', ':root{--accent:#0055ff;--link:#0055FF}\n.a{color:#0055ff;border:1px solid #0055FF}.b{color:#0055ffaa}'),
      file('index.html', screen('', '<p style="color:#0055ff">#0055ff</p><svg><path fill="#0055ff"/></svg>')),
    ];
    expect(replaceDesignVariables(files, [{ name: '--accent', value: 'red' }]).literals).toEqual([{ value: '#0055ff', count: 5 }]);
  });

  test('writes a value before an !important that had none', () => {
    expect(after(':root{--a: !important}', '--a', 'blue')).toBe(':root{--a: blue!important}');
  });

  test('a string continued over a CRLF is still a string', () => {
    const css = '.a::after { content: "x\\\r\n;} :root{--hidden: 1px}" }';
    expect(listDesignVariables([file('a.css', css)]).variables).toEqual([]);
  });

  test('never creates a variable', () => {
    expect(() => set(':root{--a:1px}', '--b', '2px')).toThrowError(expect.objectContaining({ code: 'unknown_variable' }));
  });

  test('a file whose value does not change is not rewritten', () => {
    expect(set(':root{--a:1px}', '--a', '1px').files).toEqual([]);
  });

  test.each([
    ['#000000', '#fff'],
    ['#000000', 'rgb(0 0 0 / 50%)'],
    ['rgba(0,0,0,.5)', 'oklch(0.7 0.1 200)'],
    ['red', 'transparent'],
    ['8px', '1.5rem'],
    ['8px 16px', '4px'],
    ['0', '12px'],
    ['1.4', '1.6'],
    ['200ms', '.3s'],
    ['Inter, system-ui, sans-serif', '"Fraunces", Georgia, serif'],
    ['0 1px 2px rgba(0,0,0,.2)', 'none'],
    ['0 1px 2px #000', 'inset 0 2px 4px 1px rgb(0 0 0 / 10%), 0 0 1px black'],
    ['calc(1px + 2px)', '4px'],
    ['var(--b)', '#123456'],
  ])('takes over %s the value %s', (previous, value) => {
    expect(after(`:root{--a:${previous}}`, '--a', value)).toBe(`:root{--a:${value}}`);
  });

  test.each([
    'url(x.png)',
    'URL("https://evil.test")',
    'u\\72l(x)',
    'image-set("x" 1x)',
    'red}body{display:none',
    'red; color: blue',
    '</style><script>',
    'expression(alert(1))',
    'var(--x)',
    'calc(1px)',
    'rgb(0,0,0',
    'rgb(url(x))',
    '"abierta',
    '/* x',
    '@import "x"',
    'red !important',
    '{}',
    ' ',
    '\n',
  ])('refuses %j', (value) => {
    expect(() => set(':root{--a:red}', '--a', value)).toThrowError(expect.objectContaining({ code: 'invalid_value' }));
  });

  test('keeps the kind of value a variable holds', () => {
    for (const [previous, value] of [['red', '8px'], ['8px', 'red'], ['Inter, serif', '2px'], ['200ms', 'blue']]) {
      expect(() => set(`:root{--a:${previous}}`, '--a', value!)).toThrowError(DesignVariableError);
    }
  });

  test('leaves alone a declaration that never closes, which would swallow what is written after it', () => {
    expect(() => set(':root{--a: "abierta', '--a', 'serif')).toThrowError(expect.objectContaining({ code: 'unknown_variable' }));
  });
});

describe('a hostile stylesheet is read in linear time', () => {
  const size = 400_000;
  test.each([
    ['comment openings', '/*'],
    ['quotes', '"\n\''],
    ['braces', '{'],
    ['parentheses', '('],
    ['closings', '})]'],
    ['url openings', 'url('],
    ['declarations', '--a:red;'],
    ['escapes', '\\'],
    ['spaces after a name', '{--a '],
    ['bangs', '--a:! '],
  ])('%s', (_name, unit) => {
    const hostile = `:root{--z:red}${unit.repeat(Math.ceil(size / unit.length))}`;
    const started = performance.now();
    replaceDesignVariables([file('a.css', hostile), file('index.html', screen(hostile))], [{ name: '--z', value: 'blue' }]);
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  test('many different previous values', () => {
    const css = Array.from({ length: 20_000 }, (_, index) => `.c${index}{--a:#${String(index).padStart(6, '0')};color:#000000}`).join('');
    const started = performance.now();
    const result = replaceDesignVariables([file('a.css', css)], [{ name: '--a', value: 'red' }]);
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(result.variables[0]!.previous.length).toBeLessThanOrEqual(10);
  });
});

describe('a hostile design costs no more than its size', () => {
  const quick = (work: () => void) => {
    const started = performance.now();
    work();
    expect(performance.now() - started).toBeLessThan(3_000);
  };

  test('attributes the parser copies into every paragraph are read once', () => {
    const content = `<p><b style="${'a:b;'.repeat(50_000)}" color="${'z'.repeat(100_000)}"></p>${'<p>x</p>'.repeat(3_000)}`;
    quick(() => void replaceDesignVariables([file('index.html', content), file('a.css', ':root{--a:red}')], [{ name: '--a', value: 'blue' }]));
  });

  test('many variables and many links', () => {
    const css = Array.from({ length: 100_000 }, (_, index) => `--v${index}:0;`).join('');
    const links = '<link rel="stylesheet" href="x.css">'.repeat(15_000);
    quick(() => {
      const listed = listDesignVariables([file('x.css', `:root{${css}}`), file('index.html', links)]);
      expect(listed.variables).toHaveLength(100);
      expect(listed.omitted).toBe(99_900);
    });
  });

  test('a huge old value is not searched for, nor repeated whole', () => {
    const huge = `${'a'.repeat(100_000)}b${'a'.repeat(100_000)}`;
    const files = [file('a.css', `:root{--a:${huge}}`), file('b.css', `.x{font-family:${'a'.repeat(800_000)}}`)];
    quick(() => {
      const result = replaceDesignVariables(files, [{ name: '--a', value: 'serif' }]);
      expect(result.literals).toEqual([]);
      expect(result.variables[0]!.previous[0]!.length).toBeLessThanOrEqual(201);
      expect(listDesignVariables(files).variables[0]!.values[0]!.length).toBeLessThanOrEqual(201);
    });
  });
});

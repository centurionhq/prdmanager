/** A design as a React component, converted statically (SDD-155, WO-1070). */
import { transformSync } from 'esbuild';
import { describe, expect, test } from 'vitest';
import { exportDesignReact } from '../../src/export/react.js';

const convert = (body: string, extra: Record<string, string> = {}, title = 'Alta') => exportDesignReact(new Map([['index.html', body], ...Object.entries(extra)]), title).content;
/** Throws on anything that is not valid TSX. */
const diagnostics = (code: string) => transformSync(code, { loader: 'tsx', jsx: 'automatic' }).warnings;

describe('react export (WO-1070)', () => {
  test('gives a component with React’s attribute names', () => {
    const code = convert('<div class="a" tabindex="0"><label for="n">N</label><input id="n" value="v" disabled readonly maxlength="3"></div>');

    expect(code).toContain('export default function Alta()');
    expect(code).toContain('className={"a"}');
    expect(code).toContain('tabIndex={"0"}');
    expect(code).toContain('htmlFor={"n"}');
    expect(code).toContain('defaultValue={"v"}');
    expect(code).toContain('disabled={true}');
    expect(code).toContain('readOnly={true}');
    expect(code).toContain('maxLength={"3"}');
    expect(diagnostics(code)).toEqual([]);
  });

  test('text and values are strings, so braces, quotes and tags are never code', () => {
    const code = convert('<p title="&quot;}{process.exit()}">{alert(1)} &lt;script&gt; */ `${x}`</p>');

    expect(code).toContain('{"{alert(1)} <script> */ `${x}`"}');
    expect(code).toContain('title={"\\"}{process.exit()}"}');
    expect(diagnostics(code)).toEqual([]);
  });

  test('turns inline styles into objects', () => {
    const code = convert(`<div style="color: red; -webkit-box-flex: 1; --gap: 2px; font-family: 'a;b', serif; background:url(data:image/png;base64,AA==)">x</div>`);

    expect(code).toContain(`style={{"color":"red","WebkitBoxFlex":"1","--gap":"2px","fontFamily":"'a;b', serif","background":"url(data:image/png;base64,AA==)"} as React.CSSProperties}`);
    expect(diagnostics(code)).toEqual([]);
  });

  test('converts SVG, keeps data- and aria- attributes and carries the stylesheets', () => {
    const code = convert('<html><head><link rel="stylesheet" href="s.css"></head><body><svg viewBox="0 0 1 1"><path d="M0 0" stroke-width="2" fill-rule="evenodd" data-a="1" aria-hidden="true"/></svg></body></html>', { 's.css': 'p{}' });

    expect(code).toContain('viewBox={"0 0 1 1"}');
    expect(code).toContain('strokeWidth={"2"}');
    expect(code).toContain('fillRule={"evenodd"}');
    expect(code).toContain('data-a={"1"}');
    expect(code).toContain('<style>{"p{}"}</style>');
    expect(diagnostics(code)).toEqual([]);
  });

  test('leaves out what could not be an attribute name or run', () => {
    const code = convert('<div data-{...x}="1" onclick="x()"><script>evil()</script><textarea>t{}</textarea></div>');

    expect(code).not.toMatch(/evil|onclick|\.\.\.x/);
    expect(code).toContain('<textarea defaultValue={"t{}"} />');
    expect(diagnostics(code)).toEqual([]);
  });

  test.each(['123 - ñ!', '', 'default'])('names the component from the title %o', (title) => {
    expect(diagnostics(convert('<p>x</p>', {}, title))).toEqual([]);
  });
});

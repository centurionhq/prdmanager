/** A design as one file that stands alone (SDD-155, WO-1063). */
import { describe, expect, test } from 'vitest';
import { exportDesignHtml, ExportError } from '../../src/export/html.js';

const files = (entries: Record<string, string>) => new Map(Object.entries(entries));
const HOSTILE = `<!doctype html><html><head><title>t</title><meta http-equiv="refresh" content="0;url=https://evil.test">
<link rel="stylesheet" href="https://evil.test/x.css"><link rel="stylesheet" href="styles.css"><script>alert(1)</script></head>
<body onload="alert(2)"><img src="https://evil.test/p.png"><img src="logo.svg"><a href="https://evil.test/out">out</a>
<a href="javascript:alert(3)">js</a><iframe src="https://evil.test"></iframe><form action="https://evil.test"><button formaction="https://evil.test">x</button></form>
<div style="background:url(https://evil.test/bg.png)">hola</div></body></html>`;

describe('html export (WO-1063)', () => {
  test('embeds the design’s own stylesheet and images, and nothing points outside', () => {
    const { content, notes } = exportDesignHtml(files({ 'index.html': HOSTILE, 'styles.css': 'body{color:red}@import url(https://evil.test/i.css);', 'logo.svg': '<svg/>' }));

    expect(content).toContain('body{color:red}');
    expect(content).toContain('data:image/svg+xml;base64,');
    expect(content).toContain('hola');
    expect(content).not.toMatch(/evil\.test|javascript:|<script|onload|<iframe|http-equiv="refresh"|@import/i);
    expect(notes).toEqual([]);
  });

  test('carries a policy that lets it fetch nothing', () => {
    const { content } = exportDesignHtml(files({ 'index.html': '<html lang="es"><head data-x="a>b"></head><body>x</body></html>' }));

    expect(content).toMatch(/<head data-x="a&gt;b"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:">/);
  });

  test('takes index.html, or the first screen, and says what it left out', () => {
    const { content, notes } = exportDesignHtml(files({ 'b.html': '<p>segunda</p>', 'a.html': '<p>primera</p>', 'a.css': '' }));

    expect(content).toContain('primera');
    expect(content).not.toContain('segunda');
    expect(notes).toEqual(['Se exportó la pantalla a.html; las otras 1 pantallas del diseño no van en este archivo.']);
  });

  test.each([[{}], [{ 'a.css': 'x' }]])('refuses a design with no screen: %o', (entries) => {
    expect(() => exportDesignHtml(files(entries as Record<string, string>))).toThrow(ExportError);
  });

  test('refuses a screen too complex to clean instead of exporting a placeholder', () => {
    expect(() => exportDesignHtml(files({ 'index.html': '<div>'.repeat(600) }))).toThrow(expect.objectContaining({ code: 'design_too_complex' }));
  });
});

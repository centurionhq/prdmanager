/** A design's files as one ZIP with validated names (SDD-155; WO-1064). */
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, test } from 'vitest';
import { ExportError } from '../../src/export/html.js';
import { exportDesignZip, packFiles } from '../../src/export/zip.js';

const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const files = new Map([
  ['index.html', '<html><head><link rel="stylesheet" href="styles/main.css"></head><body><h1 onclick="x()">Panel</h1><script>alert(1)</script><img src="assets/logo.png"><a href="https://evil.test">x</a></body></html>'],
  ['styles/main.css', "@import 'https://evil.test/a.css'; h1 { color: teal; background: url(https://evil.test/b.png) }"],
  ['icon.svg', '<svg xmlns="http://www.w3.org/2000/svg" onload="x()"><script>y()</script><rect width="4" height="4"/></svg>'],
  ['notas.md', '# Notas'],
]);
const read = (content: Buffer) => Object.fromEntries(Object.entries(unzipSync(content)).map(([name, bytes]) => [name, strFromU8(bytes)]));

describe('the ZIP of a design (WO-1064)', () => {
  test('holds every file of the design and the images its screens name', async () => {
    const { content } = await exportDesignZip(files, new Map([['assets/logo.png', PNG]]));

    const entries = unzipSync(content);
    expect(Object.keys(entries).sort()).toEqual(['assets/logo.png', 'icon.svg', 'index.html', 'notas.md', 'styles/main.css']);
    expect(Buffer.from(entries['assets/logo.png']!).toString('base64')).toBe('iVBORw0KGgo=');
    expect(strFromU8(entries['notas.md']!)).toBe('# Notas');
  });

  test('nothing in it runs a script or reaches outside, and the person is told the screens were cleaned', async () => {
    const { content, notes } = await exportDesignZip(files, new Map());

    const all = Object.values(read(content)).join('\n');
    expect(all).not.toMatch(/<script|onclick|onload|evil\.test|alert\(1\)/);
    expect(read(content)['index.html']).toContain('color: teal');
    expect(notes.join(' ')).toMatch(/sin scripts/);
  });

  test.each(['../fuera.html', '/etc/x.html', 'a\\..\\b.html', '.oculto.html', 'C:/x.html', 'con.html', 'dir./a.html', 'a\u0000.html', 'x.sh'])('refuses the name %j', async (name) => {
    await expect(exportDesignZip(new Map([[name, '<p>x</p>']]))).rejects.toMatchObject({ code: 'unsafe_name' });
  });

  test('two names that are one file on a disk that ignores case are refused', () => {
    expect(() => packFiles([['A.md', new Uint8Array()], ['a.md', new Uint8Array()]])).toThrow(ExportError);
  });

  test('past its size nothing is packed', () => {
    expect(() => packFiles([['a.md', new Uint8Array(30 * 1024 * 1024)]])).toThrow(/export_too_large/);
  });
});

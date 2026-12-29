/** What an uploaded file is, by its content alone (SDD-155, R18.1; WO-1075). */
import { describe, expect, test } from 'vitest';
import { detectFile, safeFileName, type DetectedFile } from '../../src/import/file-type.js';

const png = (width: number, height: number) => {
  const file = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(file);
  file.writeUInt32BE(13, 8);
  file.write('IHDR', 12);
  file.writeUInt32BE(width, 16);
  file.writeUInt32BE(height, 20);
  return file;
};
const gif = Buffer.from('474946383961' + '0a00' + '1400' + '000000', 'hex');
const jpeg = Buffer.from('ffd8ffe000104a46494600010100000100010000' + 'ffc0000b08' + '0014' + '000a' + '01011100' + 'ffd9', 'hex');
const webp = (() => {
  const file = Buffer.alloc(30);
  file.write('RIFF', 0);
  file.write('WEBPVP8X', 8);
  file.writeUIntLE(9, 24, 3);
  file.writeUIntLE(19, 27, 3);
  return file;
})();

describe('detectFile (WO-1075)', () => {
  test.each([
    ['image/png', png(10, 20)],
    ['image/gif', gif],
    ['image/jpeg', jpeg],
    ['image/webp', webp],
  ])('reads %s and its size', (type, content) => {
    expect(detectFile(content)).toMatchObject({ type, width: 10, height: 20 });
  });

  test.each([
    ['application/pdf', '%PDF-1.7\n...'],
    ['application/json', '{"a": [1]}'],
    ['text/html', '  <!DOCTYPE html><p>x</p>'],
    ['text/plain', 'a,b\n1,2\n'],
    ['text/plain', '# titulo {'],
  ])('reads %s', (type, content) => {
    expect(detectFile(Buffer.from(content))).toMatchObject({ type, width: null, height: null });
  });

  test('an SVG is an image, and comes out without what could run or fetch', () => {
    const source = '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 30" onload="alert(1)"><script>alert(2)</script><foreignObject><iframe src="https://e.test"></iframe></foreignObject><image href="https://e.test/i.png"/><path d="M0 0" fill="url(https://e.test/f)"/><text>a&nbsp;b</text></svg>';

    const file = detectFile(Buffer.from(source)) as DetectedFile;
    const text = file.content.toString();

    expect(file).toMatchObject({ type: 'image/svg+xml', width: 40, height: 30 });
    expect(text).toContain('<path');
    expect(text).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(text).not.toMatch(/script|onload|foreignObject|iframe|e\.test|&nbsp;|<image/i);
  });

  test('the name never decides: an SVG with a script called notes.txt is still cleaned as an SVG', () => {
    expect((detectFile(Buffer.from('<svg><script>x</script></svg>')) as DetectedFile).type).toBe('image/svg+xml');
  });

  test.each([
    ['binary', Buffer.from([0, 1, 2, 3])],
    ['a zip', Buffer.from('504b0304', 'hex')],
    ['invalid UTF-8', Buffer.from([0x61, 0xff, 0xfe, 0x62])],
    ['empty', Buffer.alloc(0)],
    ['a png cut short', png(1, 1).subarray(0, 12)],
    ['a png of no size', png(0, 5)],
  ])('refuses %s', (_name, content) => {
    expect(detectFile(content)).toBeNull();
  });

  test.each([
    ['../../etc/passwd', 'passwd'],
    ['C:\\x\\foto.png', 'foto.png'],
    ['..', 'archivo'],
    ['', 'archivo'],
    ['a\u0000b\nc.txt', 'abc.txt'],
    ['x'.repeat(300), 'x'.repeat(200)],
  ])('keeps %o as the harmless name %o', (given, name) => {
    expect(safeFileName(given)).toBe(name);
  });
});

describe('what is too large to even be looked into (security review H1)', () => {
  test.each([
    ['an SVG', `<svg xmlns="http://www.w3.org/2000/svg">${' '.repeat(1024 * 1024)}</svg>`],
    ['a text', 'a'.repeat(1024 * 1024 + 1)],
  ])('%s over 1 MB is refused before it is parsed', (_name, content) => {
    expect(detectFile(Buffer.from(content))).toBe('too_large');
  });
});

describe('an SVG kept cannot carry markup of another language (security review M2)', () => {
  const kept = (svg: string) => (detectFile(Buffer.from(svg)) as { content: Buffer }).content.toString();

  test.each([
    '<svg><desc><style><rect xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/></style></desc></svg>',
    '<svg><title><style><script xmlns="http://www.w3.org/2000/svg" href="x"/></style></title></svg>',
  ])('drops %s', (svg) => {
    expect(kept(svg)).not.toMatch(/onload|<script|<style/);
  });

  test('cleans the stylesheet of the SVG itself', () => {
    expect(kept('<svg><style>rect{fill:url(https://t.test/a)}</style><rect/></svg>')).not.toContain('t.test');
  });
});

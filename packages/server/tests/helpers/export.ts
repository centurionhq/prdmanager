/** Reading back an exported PDF in a test, with the machine's poppler (only ever over our own fixtures). */
import { strFromU8, unzipSync } from 'fflate';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';

export function withFile<T>(content: Buffer, use: (path: string, dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'prdm-export-test-'));
  try {
    const path = join(dir, 'file.pdf');
    writeFileSync(path, content);
    return use(path, dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The text of each page, in order. */
export function pdfPages(pdf: Buffer): string[] {
  const text = withFile(pdf, (path) => execFileSync('pdftotext', ['-q', '-enc', 'UTF-8', path, '-'], { encoding: 'utf8' }));
  return text.split('\f').slice(0, -1).map((page) => page.replace(/\s+/g, ' ').trim());
}

/** The size of the first page, in points. */
export function pdfPageSize(pdf: Buffer): [number, number] {
  const info = withFile(pdf, (path) => execFileSync('pdfinfo', [path], { encoding: 'utf8' }));
  const [, width, height] = /Page size:\s+([\d.]+) x ([\d.]+)/.exec(info)!;
  return [Number(width), Number(height)];
}

export interface PptxSlide {
  /** The text of each paragraph, in the order written. */
  text: string[];
  notes: string;
  background: Uint8Array | undefined;
  xml: string;
}

const unescape = (text: string): string => text.replace(/&(amp|lt|gt|quot|apos);/g, (_, name: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[name]!);
const paragraphs = (xml: string): string[] =>
  xml
    .split('</a:p>')
    .map((paragraph) => unescape([...paragraph.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((found) => found[1]).join('')).trim())
    .filter(Boolean);

export function pptxSlides(content: Buffer): PptxSlide[] {
  const files = unzipSync(content);
  const read = (name: string) => (files[name] ? strFromU8(files[name]) : '');
  const slides: PptxSlide[] = [];
  for (let number = 1; files[`ppt/slides/slide${number}.xml`]; number += 1) {
    const xml = read(`ppt/slides/slide${number}.xml`);
    const rels = read(`ppt/slides/_rels/slide${number}.xml.rels`);
    const notes = /Target="\.\.\/notesSlides\/([^"]+)"/.exec(rels)?.[1];
    const picture = /Target="\.\.\/media\/([^"]+)"/.exec(rels)?.[1];
    // The notes page also numbers itself; only its body placeholder holds what is said.
    const body = notes ? (read(`ppt/notesSlides/${notes}`).split('<p:sp>').find((shape) => shape.includes('type="body"')) ?? '') : '';
    slides.push({ text: paragraphs(xml), notes: paragraphs(body).join('\n'), background: picture ? files[`ppt/media/${picture}`] : undefined, xml });
  }
  return slides;
}

export interface Picture {
  width: number;
  height: number;
  /** RGB, three bytes a pixel. */
  pixels: Uint8Array;
}

/** The pixels of an 8-bit PNG without interlacing, which is what the headless browser writes. */
export function decodePng(png: Uint8Array): Picture {
  const file = Buffer.from(png);
  const width = file.readUInt32BE(16);
  const height = file.readUInt32BE(20);
  const channels = file[25] === 6 ? 4 : 3;
  if (file[24] !== 8 || (file[25] !== 2 && file[25] !== 6) || file[28] !== 0) throw new Error('unexpected png');
  const data: Buffer[] = [];
  for (let at = 8; at < file.length; at += file.readUInt32BE(at) + 12) {
    if (file.toString('latin1', at + 4, at + 8) === 'IDAT') data.push(file.subarray(at + 8, at + 8 + file.readUInt32BE(at)));
  }
  const raw = inflateSync(Buffer.concat(data));
  const stride = width * channels;
  const rows = new Uint8Array(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)]!;
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? rows[y * stride + x - channels]! : 0;
      const up = y > 0 ? rows[(y - 1) * stride + x]! : 0;
      const corner = x >= channels && y > 0 ? rows[(y - 1) * stride + x - channels]! : 0;
      const guess = left + up - corner;
      const paeth = Math.abs(guess - left) <= Math.abs(guess - up) && Math.abs(guess - left) <= Math.abs(guess - corner) ? left : Math.abs(guess - up) <= Math.abs(guess - corner) ? up : corner;
      rows[y * stride + x] = raw[y * (stride + 1) + 1 + x]! + [0, left, up, (left + up) >> 1, paeth][filter]!;
    }
  }
  const pixels = new Uint8Array(width * height * 3);
  for (let pixel = 0; pixel < width * height; pixel += 1) pixels.set(rows.subarray(pixel * channels, pixel * channels + 3), pixel * 3);
  return { width, height, pixels };
}

/** A page of a PDF as pixels, at the 96 per inch of CSS. */
export function pdfPicture(pdf: Buffer, page: number): Picture {
  const ppm = withFile(pdf, (path) => execFileSync('pdftoppm', ['-r', '96', '-f', String(page), '-l', String(page), path], { maxBuffer: 32 * 1024 * 1024 }));
  const header = /^P6\n(\d+) (\d+)\n255\n/.exec(ppm.toString('latin1', 0, 32))!;
  return { width: Number(header[1]), height: Number(header[2]), pixels: ppm.subarray(header[0].length) };
}

/** How far apart two pictures of one size are: the mean difference of a channel, over 255. */
export function meanDifference(a: Picture, b: Picture): number {
  if (a.width !== b.width || a.height !== b.height) return 255;
  let total = 0;
  for (let at = 0; at < a.pixels.length; at += 1) total += Math.abs(a.pixels[at]! - b.pixels[at]!);
  return total / a.pixels.length;
}

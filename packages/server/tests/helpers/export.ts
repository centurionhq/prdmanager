/** Reading back an exported PDF in a test, with the machine's poppler (only ever over our own fixtures). */
import { strFromU8, unzipSync } from 'fflate';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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

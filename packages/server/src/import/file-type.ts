/**
 * What an uploaded file is (SDD-155, R18.1; WO-1075), decided by its content and never by its name or what
 * the request says. Only the types of the contract are recognised; an SVG is rebuilt before it is kept.
 */
import type { AttachmentType } from '@prdm/contracts';
import { ATTACHMENT_LIMITS } from '@prdm/contracts';
import { sanitizeSvg } from '../design/sanitize.js';

export interface DetectedFile {
  type: AttachmentType;
  /** What to keep: the upload as it is, but for an SVG. */
  content: Buffer;
  width: number | null;
  height: number | null;
}

interface Size {
  width: number;
  height: number;
}

const starts = (content: Buffer, hex: string, at = 0): boolean => content.subarray(at, at + hex.length / 2).toString('hex') === hex;
const ascii = (content: Buffer, from: number, to: number): string => content.toString('latin1', from, to);

function pngSize(content: Buffer): Size | null {
  return content.length >= 24 && ascii(content, 12, 16) === 'IHDR' ? { width: content.readUInt32BE(16), height: content.readUInt32BE(20) } : null;
}

function gifSize(content: Buffer): Size | null {
  return content.length >= 10 ? { width: content.readUInt16LE(6), height: content.readUInt16LE(8) } : null;
}

/** The first start-of-frame marker carries it. */
function jpegSize(content: Buffer): Size | null {
  let at = 2;
  while (at + 9 <= content.length && content[at] === 0xff) {
    const marker = content[at + 1]!;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { height: content.readUInt16BE(at + 5), width: content.readUInt16BE(at + 7) };
    at += 2 + content.readUInt16BE(at + 2);
  }
  return null;
}

function webpSize(content: Buffer): Size | null {
  if (content.length < 30) return null;
  const chunk = ascii(content, 12, 16);
  if (chunk === 'VP8X') return { width: content.readUIntLE(24, 3) + 1, height: content.readUIntLE(27, 3) + 1 };
  if (chunk === 'VP8 ') return { width: content.readUInt16LE(26) & 0x3fff, height: content.readUInt16LE(28) & 0x3fff };
  if (chunk === 'VP8L') {
    const bits = content.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  return null;
}

function raster(content: Buffer): DetectedFile | null | undefined {
  const found: [AttachmentType, Size | null] | null = starts(content, '89504e470d0a1a0a')
    ? ['image/png', pngSize(content)]
    : starts(content, 'ffd8ff')
      ? ['image/jpeg', jpegSize(content)]
      : ascii(content, 0, 6) === 'GIF87a' || ascii(content, 0, 6) === 'GIF89a'
        ? ['image/gif', gifSize(content)]
        : ascii(content, 0, 4) === 'RIFF' && ascii(content, 8, 12) === 'WEBP'
          ? ['image/webp', webpSize(content)]
          : null;
  if (!found) return undefined;
  const [type, size] = found;
  return size && size.width > 0 && size.height > 0 ? { type, content, ...size } : null;
}

/** Text and SVG are parsed on the server's thread, so their size is checked before anything reads them. */
const MAX_PARSED_BYTES = ATTACHMENT_LIMITS.maxBytes.text;

/** An SVG's own size, from `width`/`height` or else its `viewBox`. */
function svgSize(svg: string): { width: number | null; height: number | null } {
  const root = svg.slice(0, svg.indexOf('>') + 1);
  const attribute = (name: string) => new RegExp(` ${name}="([^"]*)"`).exec(root)?.[1];
  const length = (value: string | undefined) => (value && /^\d+(\.\d+)?(px)?$/.test(value) ? Math.round(Number.parseFloat(value)) || null : null);
  const box = attribute('viewBox')?.trim().split(/[\s,]+/).map(Number);
  const fromBox = (index: number) => (box?.length === 4 && box[index]! > 0 ? Math.round(box[index]!) : null);
  return { width: length(attribute('width')) ?? fromBox(2), height: length(attribute('height')) ?? fromBox(3) };
}

/** The XML prolog and comments that may come before an SVG's root. */
const BEFORE_SVG = /^(?:\s|<\?xml[^>]*\?>|<!--[\s\S]*?-->|<!DOCTYPE svg[^>]*>)*/i;

function isJson(text: string): boolean {
  if (!/^\s*[[{]/.test(text)) return false;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

function textFile(content: Buffer): DetectedFile | null {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(content);
  } catch {
    return null;
  }
  // Control characters but tabs, line breaks and form feeds mean it is not text.
  if (/[\u0000-\u0008\u000b\u000e-\u001a]/.test(text)) return null;
  const size = { width: null, height: null };
  const body = text.slice(text.match(BEFORE_SVG)![0].length);
  if (/^<svg[\s/>]/i.test(body)) {
    const svg = sanitizeSvg(body);
    return svg ? { type: 'image/svg+xml', content: Buffer.from(svg, 'utf8'), ...svgSize(svg) } : null;
  }
  if (/^\s*<(!doctype html|html[\s>])/i.test(text)) return { type: 'text/html', content, ...size };
  return { type: isJson(text) ? 'application/json' : 'text/plain', content, ...size };
}

export function detectFile(content: Buffer): DetectedFile | 'too_large' | null {
  if (content.length === 0) return null;
  if (ascii(content, 0, 5) === '%PDF-') return { type: 'application/pdf', content, width: null, height: null };
  const image = raster(content);
  if (image !== undefined) return image;
  return content.length > MAX_PARSED_BYTES ? 'too_large' : textFile(content);
}

/** The uploaded name, only ever shown: no directories, no control characters. */
export function safeFileName(name: string): string {
  const base = name.split(/[/\\]/).pop()!.replace(/\p{Cc}/gu, '').trim().slice(0, ATTACHMENT_LIMITS.maxNameLength);
  return base === '' || base === '.' || base === '..' ? 'archivo' : base;
}

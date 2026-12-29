/**
 * A design's files as one ZIP (SDD-155; WO-1064). The files are untrusted: every name is checked so that
 * unpacking cannot write outside its own folder on any system, the screens, stylesheets and drawings are
 * cleaned as for the HTML export, and what goes in is bounded.
 */
import { zipSync } from 'fflate';
import { sanitizeCss, sanitizeSvg } from '../design/sanitize.js';
import { ExportError, standaloneScreen, type DesignFiles, type DesignImages } from './html.js';

export const ZIP_MAX_BYTES = 20 * 1024 * 1024;

const SEGMENT = /^[A-Za-z0-9_]([A-Za-z0-9._-]*[A-Za-z0-9_-])?$/;
/** Names Windows gives to devices, whatever their extension. */
const DEVICE = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;
const EXTENSION = /\.(html|css|svg|md|json|txt|png|jpg|gif|webp|tsx)$/;
const MAX_PATH = 200;
const MAX_DEPTH = 6;

export function isArchiveName(path: string): boolean {
  const segments = path.split('/');
  return path.length <= MAX_PATH && segments.length <= MAX_DEPTH && EXTENSION.test(path) && segments.every((segment) => SEGMENT.test(segment) && !DEVICE.test(segment));
}

/** The one place a ZIP of exported files is made. */
export function packFiles(entries: Iterable<readonly [string, Uint8Array]>): Buffer {
  const files: Record<string, Uint8Array> = {};
  const seen = new Set<string>();
  let bytes = 0;
  for (const [path, content] of entries) {
    if (!isArchiveName(path) || seen.has(path.toLowerCase())) throw new ExportError('unsafe_name');
    seen.add(path.toLowerCase());
    bytes += content.length;
    if (bytes > ZIP_MAX_BYTES) throw new ExportError('export_too_large');
    files[path] = content;
  }
  return Buffer.from(zipSync(files));
}

const CLEANED = 'Las pantallas, hojas de estilo y dibujos van sin scripts ni direcciones de afuera; los enlaces entre pantallas quedan inactivos.';

function cleaned(path: string, content: string, files: DesignFiles, images: DesignImages, tokensCss: string | null, deck: boolean): string | null {
  if (path.endsWith('.html')) return standaloneScreen(files, path, images, tokensCss, deck);
  if (path.endsWith('.css')) return sanitizeCss(content);
  if (path.endsWith('.svg')) return sanitizeSvg(content);
  return content;
}

export async function exportDesignZip(files: DesignFiles, images: DesignImages = new Map(), tokensCss: string | null = null, deck = false): Promise<{ content: Buffer; notes: string[] }> {
  if (files.size === 0) throw new ExportError('no_screen');
  const entries: [string, Uint8Array][] = [];
  const left: string[] = [];
  let bytes = 0;
  const add = (path: string, content: Uint8Array) => {
    bytes += content.length;
    // Checked as it grows: a screen with its images embedded is large, and there can be many.
    if (bytes > ZIP_MAX_BYTES) throw new ExportError('export_too_large');
    entries.push([path, content]);
  };
  for (const [path, source] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
    if (!isArchiveName(path)) throw new ExportError('unsafe_name');
    const content = cleaned(path, source, files, images, tokensCss, deck);
    if (content === null) left.push(path);
    else add(path, Buffer.from(content, 'utf8'));
    // Each screen is parsed whole: the server answers others between one and the next.
    await new Promise((resolve) => setImmediate(resolve));
  }
  for (const [path, url] of images) add(path, Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'));
  return { content: packFiles(entries), notes: [CLEANED, ...(left.length > 0 ? [`No entraron, porque no se pudieron limpiar: ${left.join(', ')}.`.slice(0, 500)] : [])] };
}

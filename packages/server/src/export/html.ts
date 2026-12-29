/**
 * A design as one HTML file that stands alone (SDD-155; WO-1063): the delivery sanitizer of the preview with
 * the design's stylesheets and images embedded, no script of anyone's, and a policy that lets it fetch nothing
 * wherever it is opened.
 */
import { withoutNotes } from '../design/deck.js';
import { embeddedReferences, sanitizeDesignHtml, TOO_COMPLEX } from '../design/sanitize.js';
import { pageOffsets } from '../preview/bridge.js';
import { withDesignTokens } from '../preview/design-tokens.js';

export type ExportErrorCode = 'no_screen' | 'design_too_complex' | 'export_too_large' | 'export_too_slow' | 'no_document' | 'unsafe_name' | 'no_slides' | 'too_many_slides';

export class ExportError extends Error {
  constructor(public readonly code: ExportErrorCode) {
    super(`export: ${code}`);
    this.name = 'ExportError';
  }
}

/** `path → content` of the design's files. */
export type DesignFiles = ReadonlyMap<string, string>;
/** `path → data: URL` of the images attached to the design. */
export type DesignImages = ReadonlyMap<string, string>;

export const POLICY = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:">`;
/** The serializer's own `<head>`, whose attribute values it writes between double quotes. */
const HEAD = /^(<!DOCTYPE html>)?<html(?:"[^"]*"|[^">])*><head(?:"[^"]*"|[^">])*>/;

export const screensOf = (files: DesignFiles): string[] => [...files.keys()].filter((path) => path.endsWith('.html')).sort();

/** `index.html`, or else the first screen by name. */
export function entryScreen(files: DesignFiles): string {
  const entry = files.has('index.html') ? 'index.html' : screensOf(files)[0];
  if (entry === undefined) throw new ExportError('no_screen');
  return entry;
}

/**
 * The screen at `path` standing alone, as it would be previewed: a deck's is without its speaker notes, which
 * are cut from it and not merely hidden, so that no style of the design can show them.
 */
export function standaloneScreen(files: DesignFiles, path: string, images: DesignImages = new Map(), tokensCss: string | null = null, deck = false): string {
  const html = files.get(path);
  if (html === undefined) throw new ExportError('no_screen');
  const referenced = embeddedReferences(html, path);
  const resources = new Map<string, string>();
  for (const [name, content] of files) if (name !== path && (name.endsWith('.html') || referenced.has(name))) resources.set(name, content);
  const clean = sanitizeDesignHtml(html, path, resources, images);
  if (clean === TOO_COMPLEX) throw new ExportError('design_too_complex');
  const themed = tokensCss === null ? clean : withDesignTokens({ html: clean, ...pageOffsets(clean) }, tokensCss).html;
  const page = themed.replace(HEAD, (head) => head + POLICY);
  return deck ? withoutNotes(page) : page;
}

export function exportDesignHtml(files: DesignFiles, images?: DesignImages, tokensCss?: string | null, deck?: boolean): { content: string; notes: string[] } {
  const entry = entryScreen(files);
  const others = screensOf(files).length - 1;
  return {
    content: standaloneScreen(files, entry, images, tokensCss, deck),
    notes: others > 0 ? [`Se exportó la pantalla ${entry}; las otras ${others} pantallas del diseño no van en este archivo.`] : [],
  };
}

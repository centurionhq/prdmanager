/**
 * The screens the reviewer is shown (SDD-165): what a person's preview would serve, sanitized the same way,
 * drawn by the isolated renderer.
 */
import type { DesignKind } from '@prdm/contracts';
import type { ScreenRenderer, Viewport } from '../render/renderer.js';
import type { Screenshot } from './critique.js';
import { embeddedReferences, sanitizeDesignHtml } from './sanitize.js';
import type { DesignSource } from './validate.js';

/** Each picture is paid for in every scoring. */
const MAX_SCREENS = 3;
const DESKTOP: Viewport = { width: 1280, height: 900 };
const VIEWPORTS: Partial<Record<DesignKind, Viewport>> = { mobile_app: { width: 390, height: 844 }, deck: { width: 1280, height: 720 } };

function selfContained(screen: DesignSource, files: readonly DesignSource[]): string | null {
  try {
    const referenced = embeddedReferences(screen.content, screen.path);
    const resources = new Map(files.filter((file) => file !== screen).map((file) => [file.path, referenced.has(file.path) ? file.content : '']));
    return sanitizeDesignHtml(screen.content, screen.path, resources);
  } catch {
    // Too complex to sanitize: it is not drawn.
    return null;
  }
}

export async function screenshotsOf(files: readonly DesignSource[], kind: DesignKind, renderer: ScreenRenderer, signal?: AbortSignal): Promise<Screenshot[]> {
  const viewport = VIEWPORTS[kind] ?? DESKTOP;
  const order = (path: string) => (path === 'index.html' ? '' : path);
  const screens = files
    .filter((file) => file.path.endsWith('.html'))
    .sort((a, b) => order(a.path).localeCompare(order(b.path)))
    .slice(0, MAX_SCREENS);
  const shots: Screenshot[] = [];
  // One browser at a time: this runs on the machine that serves everything else.
  for (const screen of screens) {
    const html = selfContained(screen, files);
    const png = html === null ? null : await renderer.screenshot(html, viewport, signal);
    if (png) shots.push({ path: screen.path, ...viewport, image: { mediaType: 'image/png', base64: png.toString('base64') } });
  }
  return shots;
}

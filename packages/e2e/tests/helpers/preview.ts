/** What the preview origin of the server serves, for the browser tests of the sanitizer and the bridge. */
import { seedCommand } from './bin.js';

export interface PreviewPage {
  headers: Record<string, string>;
  body: string;
}

export function previewPage(source: string, appOrigin: string, options: { files?: ReadonlyMap<string, string>; withoutNotes?: boolean } = {}): PreviewPage {
  return seedCommand<PreviewPage>({ op: 'preview', source, appOrigin, files: Object.fromEntries(options.files ?? []), withoutNotes: options.withoutNotes ?? false });
}

export function previewHeaders(nonce: string, appOrigin: string): Record<string, string> {
  return seedCommand<Record<string, string>>({ op: 'headers', nonce, appOrigin });
}

export function sanitized(source: string): string {
  return seedCommand<{ html: string }>({ op: 'sanitize', source }).html;
}

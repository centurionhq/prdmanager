/** What an importer gives: the files of a new design, and what it had to leave out. */
import { DESIGN_LIMITS } from '@prdm/contracts';
import type { EgressErrorCode } from '../net/egress.js';

export type ImportErrorCode = EgressErrorCode | 'not_html' | 'too_complex' | 'unsupported_file' | 'repository_not_found' | 'invalid_address' | 'unreadable';

export class ImportError extends Error {
  constructor(public readonly code: ImportErrorCode) {
    super(`import: ${code}`);
    this.name = 'ImportError';
  }
}

export interface ImportedDesign {
  title: string;
  files: { path: string; content: string }[];
  notes: string[];
}

export function assertFits(content: string): string {
  if (Buffer.byteLength(content, 'utf8') > DESIGN_LIMITS.maxFileBytes) throw new ImportError('too_large');
  return content;
}

export const designTitle = (title: string, fallback: string): string => title.replace(/\s+/g, ' ').trim().slice(0, 200) || fallback;

/**
 * A design system from text files a person uploads (SDD-153, WO-1013): CSS custom properties, a DESIGN.md
 * and a token JSON. The files are untrusted; only what the grammar accepts becomes a token, the prose loses
 * addresses and markup, and the rest is reported.
 */
import { DESIGN_SYSTEM_LIMITS, type DesignSystemDocument, type DesignTokens } from '@prdm/contracts';
import { convertTokens, plainProse } from '@prdm/design-content';
import { ValidationError } from '../errors.js';
import { blankDocument } from './project-systems.js';
import { tokensFromJson } from './token-export.js';

export interface UploadedFile {
  name: string;
  content: string;
}

const MAX_REPORTED = 100;

const merge = (into: DesignTokens, from: DesignTokens): DesignTokens => ({
  color: { light: { ...into.color.light, ...from.color.light }, dark: { ...into.color.dark, ...from.color.dark } },
  typography: { ...into.typography, ...from.typography },
  spacing: { ...into.spacing, ...from.spacing },
  radius: { ...into.radius, ...from.radius },
  shadow: { ...into.shadow, ...from.shadow },
});

/** The body of the voice section of a DESIGN.md. */
const voiceOf = (markdown: string): string => /^## [^\n]*Voice[^\n]*\n([\s\S]*?)(?=^## |$(?![\s\S]))/m.exec(markdown)?.[1] ?? '';

const tokensIn = (text: string): DesignTokens | null => {
  try {
    return tokensFromJson(text);
  } catch {
    return null;
  }
};

export function documentFromFiles(name: string, files: readonly UploadedFile[]): { document: DesignSystemDocument; unrecognized: string[] } {
  let document = blankDocument(name);
  const unrecognized: string[] = [];
  let used = 0;
  for (const file of files) {
    const extension = file.name.slice(file.name.lastIndexOf('.') + 1).toLowerCase();
    if (extension === 'css') {
      const { tokens, omitted } = convertTokens(file.content);
      document = { ...document, tokens: merge(document.tokens, tokens) };
      unrecognized.push(...omitted.map((token) => `${file.name}: ${token}`));
      used += 1;
    } else if (extension === 'md') {
      // Before reading it: the size is what bounds the work.
      if (file.content.length > DESIGN_SYSTEM_LIMITS.textChars) throw new ValidationError(`${file.name} is too long`);
      const rules = plainProse(file.content);
      const voice = plainProse(voiceOf(file.content));
      if (voice.length > DESIGN_SYSTEM_LIMITS.notesChars) throw new ValidationError(`the voice section of ${file.name} is too long`);
      document = { ...document, rules, voice };
      used += 1;
    } else {
      const tokens = extension === 'json' ? tokensIn(file.content) : null;
      if (tokens) {
        document = { ...document, tokens: merge(document.tokens, tokens) };
        used += 1;
      } else unrecognized.push(file.name);
    }
  }
  if (used === 0) throw new ValidationError('nothing in those files is a design system: send CSS variables, a DESIGN.md or a token JSON');
  return { document, unrecognized: unrecognized.slice(0, MAX_REPORTED) };
}

/** What one file gives, so a person can see it before anything is created. */
export interface FileReading {
  name: string;
  recognized: boolean;
  colors: number;
  typography: number;
  spacing: number;
  radius: number;
  shadow: number;
  /** Whether it brings rules or voice as text. */
  prose: boolean;
  /** The values of it that are left out. */
  ignored: string[];
}

const count = (group: Record<string, string>): number => Object.keys(group).length;

export function describeFiles(files: readonly UploadedFile[]): FileReading[] {
  return files.map((file) => {
    const nothing = { name: file.name, recognized: false, colors: 0, typography: 0, spacing: 0, radius: 0, shadow: 0, prose: false, ignored: [] };
    let read: ReturnType<typeof documentFromFiles>;
    try {
      read = documentFromFiles('x', [file]);
    } catch (error: unknown) {
      if (error instanceof ValidationError) return nothing;
      throw error;
    }
    const { tokens, rules, voice } = read.document;
    return {
      name: file.name,
      recognized: true,
      colors: new Set([...Object.keys(tokens.color.light), ...Object.keys(tokens.color.dark)]).size,
      typography: count(tokens.typography),
      spacing: count(tokens.spacing),
      radius: count(tokens.radius),
      shadow: count(tokens.shadow),
      prose: rules !== '' || voice !== '',
      ignored: read.unrecognized.map((entry) => entry.slice(file.name.length + 2)),
    };
  });
}

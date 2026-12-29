/**
 * What a project's people add to the catalog (SDD-154 F5-16, PRD-046 R15.5): text only, checked file by file
 * and taken whole or not at all. A template is stored sanitized; a skill is stored as written and is only ever
 * shown as text and read by the agent as data.
 */
import { USER_CONTENT_LIMITS, type DesignKind, type UserContentType } from '@prdm/contracts';
import { sanitizeDesignHtml, TOO_COMPLEX } from '../design/sanitize.js';
import { validateDesign } from '../design/validate.js';
import { ValidationError } from '../errors.js';

export interface UploadedFile {
  path: string;
  content: string;
}

const EXECUTABLE = /\.(sh|bash|zsh|fish|ps1|bat|cmd|exe|dll|so|dylib|bin|jar|py|rb|pl|php|js|mjs|cjs|ts|tsx|jsx|wasm|app|msi|apk|command|desktop)$/i;
const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
/** NUL and the control characters no text file has; tab, newline and carriage return are text. */
const BINARY = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f�]|\p{Surrogate}/u;

/**
 * What a screen does not draw, or draws in another order: bidirectional overrides and isolates, the invisible
 * tag block and the supplementary variation selectors. The admin who approves would not see what the model reads.
 */
const HIDDEN = /[\u202a-\u202e\u2066-\u2069\u{e0000}-\u{e007f}\u{e0100}-\u{e01ef}]/u;

export const hasHiddenText = (text: string): boolean => HIDDEN.test(text);

const EXTENSIONS: Record<UserContentType, RegExp> = { skill: /\.(md|txt|html|css)$/i, template: /\.(html|css|svg|md|txt)$/i };
const REQUIRED: Record<UserContentType, string> = { skill: 'SKILL.md', template: 'index.html' };

function problemOf(type: UserContentType, { path, content }: UploadedFile): string | null {
  const segments = path.split('/');
  if (path.includes('\\') || segments.some((segment) => segment === '' || segment === '..')) return 'sale de la carpeta';
  if (EXECUTABLE.test(path) || content.startsWith('#!')) return 'es ejecutable';
  if (BINARY.test(content)) return 'es binario';
  if (hasHiddenText(content)) return 'tiene caracteres ocultos';
  if (segments.length > 3 || path.length > 100 || !segments.every((segment) => SEGMENT.test(segment))) return 'tiene un nombre no admitido';
  if (!EXTENSIONS[type].test(path)) return 'no es un archivo de texto admitido';
  return Buffer.byteLength(content, 'utf8') > USER_CONTENT_LIMITS.maxFileBytes && type === 'skill' ? `pesa más de ${USER_CONTENT_LIMITS.maxFileBytes / 1024} KB` : null;
}

/** The template as it is kept: its one screen, with its stylesheets embedded and nothing that runs or fetches. */
export function sanitizedTemplate(files: ReadonlyMap<string, string>, kinds: readonly DesignKind[]): string {
  const source = files.get('index.html')!;
  const resources = new Map([...files].filter(([path]) => path !== 'index.html'));
  const html = sanitizeDesignHtml(source, 'index.html', resources);
  if (html === TOO_COMPLEX) throw new ValidationError('index.html es demasiado complejo');
  // Again on what is kept: a character reference becomes the character it names.
  if (hasHiddenText(html)) throw new ValidationError('No se cargó nada: index.html tiene caracteres ocultos.');
  if (Buffer.byteLength(html, 'utf8') > USER_CONTENT_LIMITS.maxTotalBytes) throw new ValidationError(`la plantilla pesa más de ${USER_CONTENT_LIMITS.maxTotalBytes / 1024} KB`);
  const issues = validateDesign([{ path: 'index.html', content: html }], { kind: kinds[0] });
  if (issues.length > 0) throw new ValidationError(`index.html no se puede usar de plantilla: ${issues.slice(0, 3).map((issue) => issue.message).join('; ')}`);
  return html;
}

/** `path → content` to store; throws with every file that is refused, so that none is taken. */
export function checkedFiles(type: UserContentType, files: readonly UploadedFile[], kinds: readonly DesignKind[]): Record<string, string> {
  if (files.length > USER_CONTENT_LIMITS.maxFiles) throw new ValidationError(`son más de ${USER_CONTENT_LIMITS.maxFiles} archivos`);
  const problems = files.flatMap((file) => {
    const problem = problemOf(type, file);
    // The name is the person's own text: one line of it, as they will read it back.
    return problem ? [`${file.path.replace(/\p{Cc}/gu, '').slice(0, 100)} ${problem}`] : [];
  });
  if (problems.length > 0) throw new ValidationError(`No se cargó nada: ${problems.join('; ')}. Mandá sólo texto.`);
  const byPath = new Map(files.map((file) => [file.path, file.content]));
  if (byPath.size !== files.length) throw new ValidationError('No se cargó nada: hay dos archivos con el mismo nombre.');
  if (!byPath.has(REQUIRED[type])) throw new ValidationError(`No se cargó nada: falta ${REQUIRED[type]}.`);
  if (files.reduce((total, file) => total + Buffer.byteLength(file.content, 'utf8'), 0) > USER_CONTENT_LIMITS.maxTotalBytes) {
    throw new ValidationError(`No se cargó nada: en total pesan más de ${USER_CONTENT_LIMITS.maxTotalBytes / 1024} KB.`);
  }
  return type === 'template' ? { 'index.html': sanitizedTemplate(byPath, kinds) } : Object.fromEntries(byPath);
}

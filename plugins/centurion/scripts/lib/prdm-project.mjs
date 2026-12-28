/**
 * Which project the repository around a directory is linked to (WO-860), read from its committed `.prdm.yaml`.
 * That file is untrusted: the only thing taken from it is `project.id`, and only in the exact id format, so it
 * can never steer a request anywhere but to another project of the server the user configured. Dependency-free.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const PROJECT_FILE = '.prdm.yaml';
/** Same format as the server's `PROJECT_ID_PATTERN` (packages/core/src/project/types.ts). */
const PROJECT_ID_PATTERN = /^prj_[0-9a-f]{16}$/;
const MAX_FILE_BYTES = 256 * 1024;

/** The `id:` of the top-level `project:` block, in the block style `prdm link` writes. Not a YAML parser. */
function readProjectId(yaml) {
  let inProject = false;
  let childIndent;
  for (const line of yaml.split(/\r?\n/)) {
    if (/^\s*(#.*)?$/.test(line)) continue;
    const indent = line.length - line.trimStart().length;
    if (indent === 0) {
      inProject = /^project:\s*(#.*)?$/.test(line);
      childIndent = undefined;
    } else if (inProject) {
      childIndent ??= indent;
      const match = indent === childIndent && /^\s+id:\s+(["']?)([^"'#\s]*)\1\s*(#.*)?$/.exec(line);
      if (match) return match[2];
    }
  }
  return undefined;
}

/** The nearest `.prdm.yaml` from `start` up to the repository root (the directory holding `.git`). */
function findProjectFile(start) {
  for (let dir = resolve(start); ; dir = dirname(dir)) {
    const file = join(dir, PROJECT_FILE);
    if (existsSync(file)) return file;
    if (existsSync(join(dir, '.git')) || dirname(dir) === dir) return undefined;
  }
}

/** `{ state: 'linked', id }`, `{ state: 'unlinked' }` or `{ state: 'invalid', file }`. Never throws. */
export function findPrdmProject(start) {
  const file = findProjectFile(start);
  if (file === undefined) return { state: 'unlinked' };
  try {
    const stats = statSync(file);
    const id = stats.isFile() && stats.size <= MAX_FILE_BYTES ? readProjectId(readFileSync(file, 'utf8')) : undefined;
    if (id !== undefined && PROJECT_ID_PATTERN.test(id)) return { state: 'linked', id };
  } catch {
    // Unreadable is as unusable as malformed.
  }
  return { state: 'invalid', file };
}

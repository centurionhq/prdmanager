#!/usr/bin/env node
/**
 * ADR-014 D1/D2 (WO-884): copies the files listed in `allowlist.json` from a local clone of the upstream
 * repository into `upstream/`, unchanged, with its LICENSE and the sha256 of each in `UPSTREAM.json`.
 *
 * The clone is untrusted data. Nothing in it is run or imported, git included: the commit is read from
 * `.git/HEAD` as text. Everything is checked before anything is written, so a rejected run leaves the package
 * as it was. `upstream/` is rebuilt each time, so dropping a line from the allowlist drops the file.
 *
 * Usage: git -C <clone> checkout --detach <commit> && node scripts/import-upstream.mjs <clone>
 */
import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { UPSTREAM_COMMIT, UPSTREAM_REPOSITORY } from '../src/upstream.ts';

export const MAX_FILE_BYTES = 512 * 1024;

const PACKAGE_DIR = resolve(import.meta.dirname, '..');
const LICENSE = 'LICENSE';

const sha256 = (content) => createHash('sha256').update(content).digest('hex');

/** A relative path made of plain segments: nothing that could name something outside the clone or its git data. */
function assertSafePath(path) {
  const segments = path.split('/');
  const unsafe = path.includes('\\') || segments.some((part) => part === '' || part === '.' || part === '..' || part.toLowerCase() === '.git');
  if (unsafe) throw new Error(`unsafe path in the allowlist: ${JSON.stringify(path)}`);
}

async function readAllowlist(packageDir) {
  const allowlist = JSON.parse(await readFile(join(packageDir, 'allowlist.json'), 'utf8'));
  if (!Array.isArray(allowlist) || !allowlist.every((path) => typeof path === 'string')) {
    throw new Error('allowlist.json must be a list of file paths');
  }
  allowlist.forEach(assertSafePath);
  return allowlist;
}

/** Looks at every segment without following it, so no link can lead the copy out of the clone. */
async function readCloneFile(cloneDir, path) {
  let current = cloneDir;
  let info;
  for (const segment of path.split('/')) {
    current = join(current, segment);
    info = await lstat(current).catch(() => {
      throw new Error(`missing in the clone: ${path}`);
    });
    if (info.isSymbolicLink()) throw new Error(`symbolic link in the clone: ${path}`);
  }
  if (!info.isFile()) throw new Error(`not a regular file: ${path}`);
  if (info.size > MAX_FILE_BYTES) throw new Error(`larger than ${MAX_FILE_BYTES} bytes: ${path}`);

  const content = await readFile(current);
  if (content.includes(0) || !content.equals(Buffer.from(content.toString('utf8')))) {
    throw new Error(`binary file, only text is imported: ${path}`);
  }
  return content;
}

async function assertCloneAt(cloneDir, commit) {
  const head = (await readCloneFile(cloneDir, '.git/HEAD')).toString('utf8').trim();
  if (head !== commit) throw new Error(`the clone must be checked out at ${commit} (detached), its HEAD is ${head}`);
}

async function writeCopy(target, content) {
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content, { mode: 0o644 });
}

export async function importUpstream({ cloneDir, packageDir = PACKAGE_DIR }) {
  const allowlist = await readAllowlist(packageDir);
  await assertCloneAt(cloneDir, UPSTREAM_COMMIT);
  const license = await readCloneFile(cloneDir, LICENSE);
  const copies = [];
  for (const path of allowlist) copies.push({ path, content: await readCloneFile(cloneDir, path) });

  await rm(join(packageDir, 'upstream'), { recursive: true, force: true });
  for (const { path, content } of copies) await writeCopy(join(packageDir, 'upstream', path), content);
  await writeCopy(join(packageDir, LICENSE), license);
  const manifest = {
    repository: UPSTREAM_REPOSITORY,
    commit: UPSTREAM_COMMIT,
    license: { path: LICENSE, sha256: sha256(license) },
    files: copies.map(({ path, content }) => ({ path, sha256: sha256(content) })),
  };
  await writeCopy(join(packageDir, 'UPSTREAM.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [cloneDir] = process.argv.slice(2);
  if (!cloneDir) {
    console.error('usage: node scripts/import-upstream.mjs <clone-dir>');
    process.exit(1);
  }
  const manifest = await importUpstream({ cloneDir: resolve(cloneDir) });
  console.log(`import-upstream: ${manifest.files.length} file(s) and ${LICENSE} from ${manifest.commit}`);
}

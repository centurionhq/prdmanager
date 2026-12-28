import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { importUpstream, MAX_FILE_BYTES } from '../../scripts/import-upstream.mjs';
import { UPSTREAM_COMMIT, UPSTREAM_REPOSITORY } from '../../src/upstream.js';

const PACKAGE_ROOT = resolve(import.meta.dirname, '../..');
const sha256 = (content: string | Buffer): string => createHash('sha256').update(content).digest('hex');

let root: string;
let cloneDir: string;
let packageDir: string;

async function put(base: string, path: string, content: string | Buffer): Promise<void> {
  await mkdir(dirname(join(base, path)), { recursive: true });
  await writeFile(join(base, path), content);
}

async function allow(...paths: string[]): Promise<void> {
  await put(packageDir, 'allowlist.json', JSON.stringify(paths));
}

async function listFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => !entry.isDirectory())
    .map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1))
    .sort();
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'prdm-import-upstream-'));
  cloneDir = join(root, 'clone');
  packageDir = join(root, 'package');
  await put(cloneDir, '.git/HEAD', `${UPSTREAM_COMMIT}\n`);
  await put(cloneDir, 'LICENSE', 'Apache License\n');
  await put(cloneDir, 'craft/typography.md', '# Typography\n');
  await put(cloneDir, 'craft/color.md', '# Color\n');
  await put(root, 'outside/secret.md', 'not part of the clone\n');
  await allow('craft/typography.md');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('importUpstream (ADR-014 D1/D2)', () => {
  test('copies the allowed files and the LICENSE, and records commit and sha256 of each', async () => {
    await importUpstream({ cloneDir, packageDir });

    expect(await listFiles(packageDir)).toEqual(['LICENSE', 'UPSTREAM.json', 'allowlist.json', 'upstream/craft/typography.md']);
    expect(await readFile(join(packageDir, 'upstream/craft/typography.md'), 'utf8')).toBe('# Typography\n');
    expect(JSON.parse(await readFile(join(packageDir, 'UPSTREAM.json'), 'utf8'))).toEqual({
      repository: UPSTREAM_REPOSITORY,
      commit: UPSTREAM_COMMIT,
      license: { path: 'LICENSE', sha256: sha256('Apache License\n') },
      files: [{ path: 'craft/typography.md', sha256: sha256('# Typography\n') }],
    });
  });

  test('drops a previously imported file that is no longer allowed', async () => {
    await importUpstream({ cloneDir, packageDir });
    await allow('craft/color.md');

    await importUpstream({ cloneDir, packageDir });

    expect(await listFiles(join(packageDir, 'upstream'))).toEqual(['craft/color.md']);
  });

  test('runs nothing from the clone and copies files without the execute bit', async () => {
    const marker = join(root, 'executed');
    const source = `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'x');\n`;
    await put(cloneDir, 'skills/demo/run.mjs', source);
    await chmod(join(cloneDir, 'skills/demo/run.mjs'), 0o755);
    await allow('skills/demo/run.mjs');

    await importUpstream({ cloneDir, packageDir });

    await expect(stat(marker)).rejects.toThrow('ENOENT');
    expect((await stat(join(packageDir, 'upstream/skills/demo/run.mjs'))).mode & 0o111).toBe(0);
  });
});

describe('importUpstream rejects, writing nothing', () => {
  async function expectRejection(message: RegExp): Promise<void> {
    await expect(importUpstream({ cloneDir, packageDir })).rejects.toThrow(message);
    expect(await listFiles(packageDir)).toEqual(['allowlist.json']);
  }

  test.each(['../outside/secret.md', 'craft/../../outside/secret.md', '/etc/hostname', '.git/HEAD', 'craft\\color.md', 'craft//color.md', ''])(
    'the allowlist path %j',
    async (path) => {
      await allow('craft/typography.md', path);

      await expectRejection(/unsafe path/);
    },
  );

  test('a symlinked file', async () => {
    await symlink(join(root, 'outside/secret.md'), join(cloneDir, 'craft/link.md'));
    await allow('craft/typography.md', 'craft/link.md');

    await expectRejection(/symbolic link/);
  });

  test('a file reached through a symlinked directory', async () => {
    await symlink(join(root, 'outside'), join(cloneDir, 'linked'));
    await allow('linked/secret.md');

    await expectRejection(/symbolic link/);
  });

  test('a symlinked LICENSE', async () => {
    await rm(join(cloneDir, 'LICENSE'));
    await symlink(join(root, 'outside/secret.md'), join(cloneDir, 'LICENSE'));

    await expectRejection(/symbolic link/);
  });

  test('a clone without LICENSE', async () => {
    await rm(join(cloneDir, 'LICENSE'));

    await expectRejection(/LICENSE/);
  });

  test('a directory in the allowlist', async () => {
    await allow('craft');

    await expectRejection(/not a regular file/);
  });

  test.each([
    ['a NUL byte', Buffer.from([0x61, 0x00, 0x62])],
    ['bytes that are not UTF-8', Buffer.from([0xff, 0xfe, 0x41])],
  ])('a binary file with %s', async (_label, content) => {
    await put(cloneDir, 'craft/image.png', content);
    await allow('craft/image.png');

    await expectRejection(/binary/);
  });

  test('a file over the size limit', async () => {
    await put(cloneDir, 'craft/big.md', 'a'.repeat(MAX_FILE_BYTES + 1));
    await allow('craft/big.md');

    await expectRejection(/larger than/);
  });

  test('a clone checked out at another commit', async () => {
    await put(cloneDir, '.git/HEAD', 'ref: refs/heads/main\n');

    await expectRejection(/checked out at/);
  });

  test('an allowlist that is not a list of strings', async () => {
    await put(packageDir, 'allowlist.json', '{"craft": true}');

    await expectRejection(/allowlist/);
  });
});

describe('the committed package (ADR-014 D1)', () => {
  test('pins the upstream commit and its copies match the recorded sha256', async () => {
    const manifest = JSON.parse(await readFile(join(PACKAGE_ROOT, 'UPSTREAM.json'), 'utf8')) as {
      repository: string;
      commit: string;
      license: { path: string; sha256: string };
      files: { path: string; sha256: string }[];
    };
    const allowlist = JSON.parse(await readFile(join(PACKAGE_ROOT, 'allowlist.json'), 'utf8')) as string[];

    expect(manifest).toMatchObject({ repository: UPSTREAM_REPOSITORY, commit: UPSTREAM_COMMIT });
    expect(sha256(await readFile(join(PACKAGE_ROOT, manifest.license.path)))).toBe(manifest.license.sha256);
    expect(manifest.files.map((file) => file.path)).toEqual(allowlist);
    for (const file of manifest.files) {
      expect(sha256(await readFile(join(PACKAGE_ROOT, 'upstream', file.path))), file.path).toBe(file.sha256);
    }
  });
});
